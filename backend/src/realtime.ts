import { Server, type Socket } from "socket.io";
import { z } from "zod";
import { resolveToken } from "./auth.js";
import { prisma } from "./db.js";
import { createNotification, publishNotification } from "./services/notifications.js";

type UserSocket = Socket & { data: { userId?: string; sessionId?: string } };
type Acknowledge = (result: object) => void;
const chatInput = z.object({
  conversationId: z.string().min(1),
  content: z.string().trim().min(1).max(5000),
  parentMessageId: z.string().min(1).max(128).optional(),
});
const idInput = z.object({ conversationId: z.string().min(1) });
const callIdInput = z.object({ callId: z.string().min(1).max(128) }).strict();
const callStartInput = z.object({ conversationId: z.string().min(1).max(128) }).strict();
const callDescriptionInput = z.object({
  callId: z.string().min(1).max(128),
  description: z.object({
    type: z.enum(["offer", "answer"]),
    sdp: z.string().min(1).max(100_000),
  }).strict(),
}).strict();
const iceCandidateInput = z.object({
  callId: z.string().min(1).max(128),
  candidate: z.object({
    candidate: z.string().max(4096),
    sdpMid: z.string().max(256).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(65_535).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  }).strict(),
}).strict();

const activeCallStatuses = ["RINGING", "ACCEPTED"] as const;
const callTimers = new Map<string, NodeJS.Timeout>();

function clearCallTimer(callId: string) {
  const timer = callTimers.get(callId);
  if (timer) clearTimeout(timer);
  callTimers.delete(callId);
}

function safelyRun(action: () => Promise<void>, acknowledge?: Acknowledge) {
  void action().catch((error: unknown) => {
    console.error("Socket action failed:", error);
    acknowledge?.({ error: "The action could not be completed." });
  });
}

export function attachSocketServer(io: Server) {
  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth.token === "string" ? socket.handshake.auth.token : "";
      const auth = await resolveToken(token);
      if (!auth) {
        next(new Error("Authentication required."));
        return;
      }
      (socket as UserSocket).data.userId = auth.userId;
      (socket as UserSocket).data.sessionId = auth.sessionId;
      next();
    } catch (error) {
      console.error("Socket authentication failed:", error);
      next(new Error("Authentication could not be verified."));
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as UserSocket;
    const userId = socket.data.userId;
    const sessionId = socket.data.sessionId;
    if (!userId || !sessionId) return;

    socket.join(`user:${userId}`);
    socket.join(`session:${sessionId}`);
    void prisma.conversationMember
      .findMany({ where: { userId }, select: { conversationId: true } })
      .then((memberships) => {
        for (const membership of memberships) {
          void socket.join(`conversation:${membership.conversationId}`);
        }
      })
      .catch((error: unknown) => console.error("Could not join conversation socket rooms:", error));

    const sentAt: number[] = [];
    const callStartAt: number[] = [];
    const callSignalAt: number[] = [];
    const relaySignal = async (
      raw: unknown,
      acknowledge: Acknowledge | undefined,
      kind: "offer" | "answer" | "ice-candidate",
    ) => {
      const now = Date.now();
      while (callSignalAt.length > 0 && callSignalAt[0] <= now - 10_000) callSignalAt.shift();
      if (callSignalAt.length >= 40) {
        acknowledge?.({ error: "Call signaling is temporarily rate limited." });
        return;
      }

      let callId: string;
      let eventPayload: object;
      if (kind === "ice-candidate") {
        const parsed = iceCandidateInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call signaling data." });
          return;
        }
        callId = parsed.data.callId;
        eventPayload = { callId, candidate: parsed.data.candidate };
      } else {
        const parsed = callDescriptionInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call signaling data." });
          return;
        }
        callId = parsed.data.callId;
        if ((kind === "offer" && parsed.data.description.type !== "offer") ||
            (kind === "answer" && parsed.data.description.type !== "answer")) {
          acknowledge?.({ error: "Call description type does not match the signaling event." });
          return;
        }
        eventPayload = { callId, description: parsed.data.description };
      }
      const call = await prisma.videoCall.findFirst({
        where: {
          id: callId,
          status: "ACCEPTED",
          OR: [{ callerId: userId }, { calleeId: userId }],
        },
        select: { id: true, callerId: true, calleeId: true },
      });
      if (!call) {
        acknowledge?.({ error: "Call not found or no longer active." });
        return;
      }
      if ((kind === "offer" && call.callerId !== userId) || (kind === "answer" && call.calleeId !== userId)) {
        acknowledge?.({ error: "This account cannot send that call description." });
        return;
      }
      const blocked = await prisma.blockedUser.findFirst({
        where: {
          OR: [
            { blockerId: call.callerId, blockedId: call.calleeId },
            { blockerId: call.calleeId, blockedId: call.callerId },
          ],
        },
        select: { blockerId: true },
      });
      if (blocked) {
        acknowledge?.({ error: "This call is no longer available." });
        return;
      }

      const recipientId = call.callerId === userId ? call.calleeId : call.callerId;
      io.to(`user:${recipientId}`).emit(`call:${kind}`, eventPayload);
      callSignalAt.push(now);
      acknowledge?.({ ok: true });
    };

    socket.on("room:join", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const parsed = idInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid room." });
          return;
        }
        const room = await prisma.conversation.findFirst({
          where: { id: parsed.data.conversationId, type: "PUBLIC" },
          select: { id: true },
        });
        if (!room) {
          acknowledge?.({ error: "Public room not found." });
          return;
        }
        await prisma.conversationMember.upsert({
          where: { conversationId_userId: { conversationId: room.id, userId } },
          create: { conversationId: room.id, userId },
          update: {},
        });
        await socket.join(`conversation:${room.id}`);
        acknowledge?.({ ok: true });
      }, acknowledge);
    });

    socket.on("conversation:join", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const parsed = idInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid conversation." });
          return;
        }
        const membership = await prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: parsed.data.conversationId,
              userId,
            },
          },
          select: { conversationId: true },
        });
        if (!membership) {
          acknowledge?.({ error: "Conversation not found." });
          return;
        }
        await socket.join(`conversation:${membership.conversationId}`);
        acknowledge?.({ ok: true });
      }, acknowledge);
    });

    socket.on("message:send", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const now = Date.now();
        while (sentAt.length > 0 && sentAt[0] <= now - 10_000) sentAt.shift();
        if (sentAt.length >= 12) {
          acknowledge?.({ error: "You are sending messages too quickly." });
          return;
        }
        const parsed = chatInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Message must contain 1 to 5000 characters." });
          return;
        }
        sentAt.push(now);

        const conversation = await prisma.conversation.findFirst({
          where: {
            id: parsed.data.conversationId,
            members: { some: { userId } },
          },
          select: { id: true, type: true, members: { select: { userId: true } } },
        });
        if (!conversation) {
          acknowledge?.({ error: "Conversation not found." });
          return;
        }
        if (conversation.type === "PRIVATE") {
          const otherIds = conversation.members.map((member) => member.userId).filter((id) => id !== userId);
          const blocked = await prisma.blockedUser.findFirst({
            where: {
              OR: otherIds.flatMap((otherId) => [
                { blockerId: userId, blockedId: otherId },
                { blockerId: otherId, blockedId: userId },
              ]),
            },
          });
          if (blocked) {
            acknowledge?.({ error: "This conversation is not available." });
            return;
          }
        }

        const parentMessage = parsed.data.parentMessageId
          ? await prisma.message.findFirst({
            where: {
              id: parsed.data.parentMessageId,
              conversationId: conversation.id,
              deletedAt: null,
            },
            select: {
              id: true,
              content: true,
              sender: { select: { username: true, profile: { select: { fullName: true } } } },
            },
          })
          : null;
        if (parsed.data.parentMessageId && !parentMessage) {
          acknowledge?.({ error: "The message you are replying to is not available." });
          return;
        }

        const { message, notifications } = await prisma.$transaction(async (transaction) => {
          const createdMessage = await transaction.message.create({
            data: {
              conversationId: conversation.id,
              senderId: userId,
              content: parsed.data.content,
              ...(parentMessage ? { parentMessageId: parentMessage.id } : {}),
            },
            select: {
              id: true,
              content: true,
              senderId: true,
              conversationId: true,
              createdAt: true,
              editedAt: true,
              parentMessageId: true,
              sender: { select: { username: true, profile: { select: { fullName: true } } } },
              reactions: { select: { userId: true, emoji: true } },
            },
          });
          const notifications = conversation.type === "PRIVATE"
            ? await Promise.all(conversation.members
              .filter((member) => member.userId !== userId)
              .map(async (member) => ({
                recipientId: member.userId,
                notification: await createNotification(transaction, {
                  recipientId: member.userId,
                  actorId: userId,
                  type: "MESSAGE",
                  entityId: conversation.id,
                }),
              })))
            : [];
          return {
            message: {
              ...createdMessage,
              replyTo: parentMessage,
              attachments: [],
              voiceMedia: null,
            },
            notifications,
          };
        });
        io.to(`conversation:${conversation.id}`).emit("message:new", message);
        for (const { recipientId, notification } of notifications) {
          publishNotification(io, recipientId, notification);
        }
        acknowledge?.({ ok: true, message });
      }, acknowledge);
    });

    socket.on("typing:start", (raw: unknown) => {
      safelyRun(async () => {
        const parsed = idInput.safeParse(raw);
        if (!parsed.success) return;
        const membership = await prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: parsed.data.conversationId,
              userId,
            },
          },
          select: { conversationId: true },
        });
        if (membership) {
          socket.to(`conversation:${membership.conversationId}`).emit("typing", {
            conversationId: membership.conversationId,
            userId,
            active: true,
          });
        }
      });
    });

    socket.on("typing:stop", (raw: unknown) => {
      safelyRun(async () => {
        const parsed = idInput.safeParse(raw);
        if (!parsed.success) return;
        const membership = await prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: parsed.data.conversationId,
              userId,
            },
          },
          select: { conversationId: true },
        });
        if (membership) {
          socket.to(`conversation:${membership.conversationId}`).emit("typing", {
            conversationId: membership.conversationId,
            userId,
            active: false,
          });
        }
      });
    });

    socket.on("message:read", (raw: unknown) => {
      safelyRun(async () => {
        const parsed = idInput.safeParse(raw);
        if (!parsed.success) return;
        const membership = await prisma.conversationMember.findUnique({
          where: {
            conversationId_userId: {
              conversationId: parsed.data.conversationId,
              userId,
            },
          },
          select: { conversationId: true },
        });
        if (!membership) return;
        const readAt = new Date();
        await prisma.conversationMember.update({
          where: {
            conversationId_userId: {
              conversationId: membership.conversationId,
              userId,
            },
          },
          data: { lastReadAt: readAt },
        });
        socket.to(`conversation:${membership.conversationId}`).emit("message:read", {
          conversationId: membership.conversationId,
          userId,
          readAt,
        });
      });
    });

    socket.on("call:start", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const now = Date.now();
        while (callStartAt.length > 0 && callStartAt[0] <= now - 10 * 60_000) callStartAt.shift();
        if (callStartAt.length >= 5) {
          acknowledge?.({ error: "You have started too many calls. Please wait before trying again." });
          return;
        }
        const parsed = callStartInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call request." });
          return;
        }
        const conversation = await prisma.conversation.findFirst({
          where: {
            id: parsed.data.conversationId,
            type: "PRIVATE",
            members: { some: { userId } },
          },
          select: {
            id: true,
            members: {
              select: {
                userId: true,
                user: { select: { username: true, disabledAt: true, profile: { select: { fullName: true } } } },
              },
            },
          },
        });
        if (!conversation || conversation.members.length !== 2) {
          acknowledge?.({ error: "Video calls are only available in active one-to-one conversations." });
          return;
        }
        const callee = conversation.members.find((member) => member.userId !== userId);
        if (!callee || callee.user.disabledAt) {
          acknowledge?.({ error: "This user is not available for a call." });
          return;
        }
        const blocked = await prisma.blockedUser.findFirst({
          where: {
            OR: [
              { blockerId: userId, blockedId: callee.userId },
              { blockerId: callee.userId, blockedId: userId },
            ],
          },
          select: { blockerId: true },
        });
        if (blocked) {
          acknowledge?.({ error: "This conversation is not available." });
          return;
        }

        const callResult = await prisma.$transaction(async (transaction) => {
          await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 2)::text) AS lock_acquired`;
          const blocked = await transaction.blockedUser.findFirst({
            where: {
              OR: [
                { blockerId: userId, blockedId: callee.userId },
                { blockerId: callee.userId, blockedId: userId },
              ],
            },
            select: { blockerId: true },
          });
          if (blocked) return null;
          const now = new Date();
          await transaction.videoCall.updateMany({
            where: {
              status: "RINGING",
              createdAt: { lt: new Date(now.getTime() - 30_000) },
              OR: [
                { callerId: userId },
                { calleeId: userId },
                { callerId: callee.userId },
                { calleeId: callee.userId },
              ],
            },
            data: { status: "MISSED", endedAt: now },
          });
          await transaction.videoCall.updateMany({
            where: {
              status: "ACCEPTED",
              createdAt: { lt: new Date(now.getTime() - 12 * 60 * 60_000) },
              OR: [
                { callerId: userId },
                { calleeId: userId },
                { callerId: callee.userId },
                { calleeId: callee.userId },
              ],
            },
            data: { status: "ENDED", endedAt: now },
          });
          const busyCall = await transaction.videoCall.findFirst({
            where: {
              status: { in: [...activeCallStatuses] },
              OR: [
                { callerId: userId },
                { calleeId: userId },
                { callerId: callee.userId },
                { calleeId: callee.userId },
              ],
            },
            select: { id: true },
          });
          if (busyCall) return null;
          const call = await transaction.videoCall.create({
            data: { conversationId: conversation.id, callerId: userId, calleeId: callee.userId },
            select: { id: true, conversationId: true },
          });
          const notification = await createNotification(transaction, {
            recipientId: callee.userId,
            actorId: userId,
            type: "VIDEO_CALL",
            entityId: conversation.id,
          });
          return { call, notification };
        });
        if (!callResult) {
          acknowledge?.({ error: "You or the other user is already on a call." });
          return;
        }
        const { call, notification } = callResult;
        publishNotification(io, callee.userId, notification);
        callStartAt.push(now);

        const timer = setTimeout(() => {
          safelyRun(async () => {
            const expired = await prisma.videoCall.updateMany({
              where: { id: call.id, status: "RINGING" },
              data: { status: "MISSED", endedAt: new Date() },
            });
            if (expired.count > 0) {
              io.to(`user:${userId}`).to(`user:${callee.userId}`).emit("call:missed", {
                callId: call.id,
                conversationId: call.conversationId,
              });
            }
            callTimers.delete(call.id);
          });
        }, 30_000);
        callTimers.set(call.id, timer);

        const caller = await prisma.user.findUniqueOrThrow({
          where: { id: userId },
          select: { username: true, profile: { select: { fullName: true } } },
        });
        io.to(`user:${callee.userId}`).emit("call:incoming", {
          callId: call.id,
          conversationId: conversation.id,
          caller: { username: caller.username, fullName: caller.profile?.fullName ?? caller.username },
        });
        acknowledge?.({ ok: true, call });
      }, acknowledge);
    });

    socket.on("call:accept", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const parsed = callIdInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call." });
          return;
        }
        const call = await prisma.videoCall.findFirst({
          where: { id: parsed.data.callId, calleeId: userId, status: "RINGING" },
          select: { id: true, callerId: true, calleeId: true },
        });
        if (!call) {
          acknowledge?.({ error: "This call is no longer available." });
          return;
        }
        const blocked = await prisma.blockedUser.findFirst({
          where: {
            OR: [
              { blockerId: call.callerId, blockedId: call.calleeId },
              { blockerId: call.calleeId, blockedId: call.callerId },
            ],
          },
          select: { blockerId: true },
        });
        if (blocked) {
          acknowledge?.({ error: "This call is no longer available." });
          return;
        }
        const accepted = await prisma.videoCall.updateMany({
          where: { id: call.id, calleeId: userId, status: "RINGING" },
          data: { status: "ACCEPTED", acceptedAt: new Date() },
        });
        if (accepted.count === 0) {
          acknowledge?.({ error: "This call has already been answered or ended." });
          return;
        }
        clearCallTimer(call.id);
        io.to(`user:${call.callerId}`).to(`user:${call.calleeId}`).emit("call:accepted", { callId: call.id });
        acknowledge?.({ ok: true });
      }, acknowledge);
    });

    socket.on("call:reject", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const parsed = callIdInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call." });
          return;
        }
        const call = await prisma.videoCall.findFirst({
          where: { id: parsed.data.callId, calleeId: userId, status: "RINGING" },
          select: { id: true, callerId: true, calleeId: true },
        });
        if (!call) {
          acknowledge?.({ error: "This call is no longer available." });
          return;
        }
        const rejected = await prisma.videoCall.updateMany({
          where: { id: call.id, calleeId: userId, status: "RINGING" },
          data: { status: "REJECTED", endedAt: new Date() },
        });
        if (rejected.count === 0) {
          acknowledge?.({ error: "This call has already been answered or ended." });
          return;
        }
        clearCallTimer(call.id);
        io.to(`user:${call.callerId}`).to(`user:${call.calleeId}`).emit("call:rejected", { callId: call.id });
        acknowledge?.({ ok: true });
      }, acknowledge);
    });

    socket.on("call:end", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(async () => {
        const parsed = callIdInput.safeParse(raw);
        if (!parsed.success) {
          acknowledge?.({ error: "Invalid call." });
          return;
        }
        const call = await prisma.videoCall.findFirst({
          where: {
            id: parsed.data.callId,
            status: { in: [...activeCallStatuses] },
            OR: [{ callerId: userId }, { calleeId: userId }],
          },
          select: { id: true, callerId: true, calleeId: true },
        });
        if (!call) {
          acknowledge?.({ ok: true });
          return;
        }
        const ended = await prisma.videoCall.updateMany({
          where: { id: call.id, status: { in: [...activeCallStatuses] } },
          data: { status: "ENDED", endedAt: new Date() },
        });
        if (ended.count > 0) {
          clearCallTimer(call.id);
          io.to(`user:${call.callerId}`).to(`user:${call.calleeId}`).emit("call:ended", {
            callId: call.id,
            endedBy: userId,
          });
        }
        acknowledge?.({ ok: true });
      }, acknowledge);
    });

    socket.on("call:offer", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(() => relaySignal(raw, acknowledge, "offer"));
    });
    socket.on("call:answer", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(() => relaySignal(raw, acknowledge, "answer"));
    });
    socket.on("call:ice-candidate", (raw: unknown, acknowledge?: Acknowledge) => {
      safelyRun(() => relaySignal(raw, acknowledge, "ice-candidate"));
    });

    socket.on("disconnect", () => {
      setTimeout(() => {
        safelyRun(async () => {
          const remainingSockets = await io.in(`user:${userId}`).fetchSockets();
          if (remainingSockets.length > 0) return;
          const calls = await prisma.videoCall.findMany({
            where: {
              status: { in: [...activeCallStatuses] },
              OR: [{ callerId: userId }, { calleeId: userId }],
            },
            select: { id: true, callerId: true, calleeId: true },
          });
          const ended = await prisma.videoCall.updateMany({
            where: { id: { in: calls.map((call) => call.id) }, status: { in: [...activeCallStatuses] } },
            data: { status: "ENDED", endedAt: new Date() },
          });
          if (ended.count === 0) return;
          for (const call of calls) {
            clearCallTimer(call.id);
            const otherId = call.callerId === userId ? call.calleeId : call.callerId;
            io.to(`user:${otherId}`).emit("call:ended", { callId: call.id, reason: "disconnected" });
          }
        });
      }, 1500);
    });
  });
}

export function getOnlineUserCount(io: Server) {
  const ids = new Set<string>();
  for (const socket of io.sockets.sockets.values()) {
    const userId = (socket as UserSocket).data.userId;
    if (userId) ids.add(userId);
  }
  return ids.size;
}

export function isUserOnline(io: Server, userId: string) {
  for (const socket of io.sockets.sockets.values()) {
    if ((socket as UserSocket).data.userId === userId) return true;
  }
  return false;
}
