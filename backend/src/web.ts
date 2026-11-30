import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import { tmpdir } from "node:os";
import { unlink } from "node:fs/promises";
import { z } from "zod";
import type { Server } from "socket.io";
import { authOf, hashIdentifier, issueToken, requireAuth, requireOwner, requireOwnerPermission } from "./auth.js";
import { prisma } from "./db.js";
import { getOnlineUserCount, isUserOnline } from "./realtime.js";
import { OtpProviderError, sendOtp, verifyOtp } from "./services/msg91.js";
import {
  beginGoogleOAuth,
  clearStateCookie,
  finishGoogleOAuth,
  GoogleOAuthError,
} from "./services/google-oauth.js";
import {
  createVideoThumbnail,
  deleteMediaObjects,
  getSignedMediaUrl,
  inspectMediaFile,
  MediaStorageError,
  storeMediaObjects,
} from "./services/media-storage.js";
import { isRandomCandidateCompatible } from "./services/random-matching.js";
import { createIceServers, TurnConfigurationError } from "./services/turn-credentials.js";
import { createNotification, publishNotification } from "./services/notifications.js";
import { inspectVoiceRecording, VoiceRecordingError } from "./services/voice-storage.js";
import { EmailConfigurationError, getSmtpConfiguration, sendPasswordResetEmail } from "./services/email.js";

const registerSchema = z.object({
  email: z.string().email().max(254).transform((value) => value.trim().toLowerCase()),
  username: z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72, {
    message: "Password must be at most 72 UTF-8 bytes.",
  }),
  fullName: z.string().trim().min(1).max(80),
});
const loginSchema = z.object({
  email: z.string().email().transform((value) => value.trim().toLowerCase()),
  password: z.string().min(1).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72, {
    message: "Password must be at most 72 UTF-8 bytes.",
  }),
});
const forgotPasswordSchema = z.object({
  email: z.string().email().max(254).transform((value) => value.trim().toLowerCase()),
}).strict();
const passwordResetSchema = z.object({
  token: z.string().min(32).max(128),
  password: z.string().min(8).max(72).refine((value) => Buffer.byteLength(value, "utf8") <= 72, {
    message: "Password must be at most 72 UTF-8 bytes.",
  }),
}).strict();
const indianPhoneSchema = z.string().trim().transform((value) => {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  return value;
}).pipe(z.string().regex(/^\+91[6-9]\d{9}$/, "Enter a valid Indian mobile number with +91."));
const otpRequestSchema = z.object({
  phoneNumber: indianPhoneSchema,
  intent: z.enum(["LOGIN", "REGISTER"]),
});
const otpVerifySchema = z.object({
  phoneNumber: indianPhoneSchema,
  otp: z.string().regex(/^\d{6}$/, "Enter the 6-digit OTP."),
  username: z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/).transform((value) => value.toLowerCase()).optional(),
  fullName: z.string().trim().min(1).max(80).optional(),
});
const profileUpdateSchema = z.object({
  username: z.string().trim().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/).transform((value) => value.toLowerCase()).optional(),
  fullName: z.string().trim().min(1).max(80).optional(),
  bio: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).transform((value) => value || null).nullable().optional(),
  state: z.string().trim().max(80).transform((value) => value || null).nullable().optional(),
  isPrivate: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one profile field to update.");
const messageQuerySchema = z.object({
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const feedQuerySchema = z.object({
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const notificationQuerySchema = z.object({
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const postCaptionSchema = z.string().trim().max(2200).default("");
const commentSchema = z.object({ content: z.string().trim().min(1).max(1000) });
const createReportSchema = z.object({
  targetType: z.enum(["USER", "POST"]),
  targetId: z.string().trim().min(1).max(128),
  reason: z.enum(["SPAM", "HARASSMENT", "HATE_SPEECH", "SEXUAL_CONTENT", "VIOLENCE", "SCAM", "OTHER"]),
  details: z.string().trim().max(1000).optional(),
});
const reportStatusSchema = z.object({
  status: z.enum(["RESOLVED", "DISMISSED"]),
  resolutionNote: z.string().trim().max(1000).optional(),
});
const teamRoleSchema = z.enum(["MODERATOR", "CONTENT_MANAGER", "SUPPORT_MANAGER", "ANALYST"]);
const teamPermissionSchema = z.enum(["REPORTS_REVIEW", "CONTENT_MODERATE", "USERS_SUSPEND", "ANALYTICS_VIEW"]);
const teamInvitationSchema = z.object({
  email: z.string().email().max(254).transform((value) => value.trim().toLowerCase()),
  role: teamRoleSchema,
  permissions: z.array(teamPermissionSchema).max(4).default([]),
}).strict();
const teamMemberUpdateSchema = z.object({
  role: teamRoleSchema,
  permissions: z.array(teamPermissionSchema).max(4),
}).strict();
const announcementSchema = z.object({
  message: z.string().trim().min(1).max(280),
}).strict();
const randomQueueSchema = z.object({
  preference: z.enum(["ANYWHERE", "SAME_STATE"]).optional(),
});
const randomPreferenceSchema = z.object({
  preference: z.enum(["ANYWHERE", "SAME_STATE"]),
}).strict();
const mediaUpload = multer({
  dest: tmpdir(),
  limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 1, fieldSize: 2200, parts: 2 },
});
const chatMediaUpload = multer({
  dest: tmpdir(),
  limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 2, fieldSize: 5000, parts: 3 },
});
const voiceUpload = multer({
  dest: tmpdir(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 1, fieldSize: 128, parts: 2 },
});
const editMessageSchema = z.object({
  content: z.string().trim().min(1).max(5000),
}).strict();
const chatAttachmentSchema = z.object({
  caption: z.string().trim().max(5000).default(""),
  parentMessageId: z.string().min(1).max(128).optional(),
}).strict();
const messageSearchSchema = z.object({
  q: z.string().trim().min(2).max(100),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
const messageReactionSchema = z.object({
  emoji: z.enum(["👍", "❤️", "😂", "😮", "😢", "🙏"]),
  active: z.boolean(),
}).strict();

type ChatMessageRecord = {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  parentMessageId: string | null;
  sender: { username: string; profile: { fullName: string } | null };
  parentMessage: {
    id: string;
    content: string;
    deletedAt: Date | null;
    sender: { username: string; profile: { fullName: string } | null };
  } | null;
  mediaFiles: {
    id: string;
    objectKey: string;
    thumbnailKey: string | null;
    contentType: string;
    sizeBytes: number;
    mediaType: "IMAGE" | "VIDEO" | "VOICE";
  }[];
  reactions: { userId: string; emoji: string }[];
};
type ChatMedia = {
  id: string;
  mediaType: "IMAGE" | "VIDEO" | "VOICE";
  contentType: string;
  sizeBytes: number;
  url: string;
  thumbnailUrl: string | null;
  durationSeconds?: number;
};

const chatMessageSelect = {
  id: true,
  conversationId: true,
  senderId: true,
  content: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  parentMessageId: true,
  sender: { select: { username: true, profile: { select: { fullName: true } } } },
  parentMessage: {
    select: {
      id: true,
      content: true,
      deletedAt: true,
      sender: { select: { username: true, profile: { select: { fullName: true } } } },
    },
  },
  mediaFiles: {
    select: {
      id: true,
      objectKey: true,
      thumbnailKey: true,
      contentType: true,
      sizeBytes: true,
      mediaType: true,
    },
  },
  reactions: { select: { userId: true, emoji: true } },
} as const;

async function presentChatMessage(message: ChatMessageRecord) {
  const attachments: ChatMedia[] = await Promise.all(message.mediaFiles.map(async (media) => ({
    id: media.id,
    mediaType: media.mediaType,
    contentType: media.contentType,
    sizeBytes: media.sizeBytes,
    url: await getSignedMediaUrl(media.objectKey),
    thumbnailUrl: media.thumbnailKey ? await getSignedMediaUrl(media.thumbnailKey) : null,
  })));
  const { mediaFiles, parentMessage, ...rest } = message;
  const voiceMedia = attachments.find((media) => media.mediaType === "VOICE") ?? null;
  return {
    ...rest,
    replyTo: parentMessage ? {
      id: parentMessage.id,
      content: parentMessage.deletedAt ? "Message deleted" : parentMessage.content,
      sender: parentMessage.sender,
    } : null,
    attachments: attachments.filter((media) => media.mediaType !== "VOICE"),
    voiceMedia,
  };
}

export function createApp(io: Server) {
  const router = Router();
  const findVisiblePost = (postId: string, userId: string) => prisma.post.findFirst({
    where: {
      id: postId,
      OR: [
        { userId },
        { user: { profile: { is: { isPrivate: false } } } },
        { user: { followers: { some: { followerId: userId } } } },
      ],
      AND: [
        { user: { blocksReceived: { none: { blockerId: userId } } } },
        { user: { blocksInitiated: { none: { blockedId: userId } } } },
      ],
    },
    select: { id: true, userId: true },
  });
  const withSignedMediaUrls = async <T extends {
    media: { objectKey: string; thumbnailKey: string | null; mediaType: "IMAGE" | "VIDEO" | "VOICE" };
  }>(post: T) => {
    if (post.media.mediaType === "VOICE") {
      throw new Error("Voice recordings cannot be exposed as feed posts.");
    }
    const { objectKey, thumbnailKey, ...media } = post.media;
    const publicUrl = await getSignedMediaUrl(objectKey);
    const thumbnailUrl = media.mediaType === "IMAGE"
      ? publicUrl
      : thumbnailKey
        ? await getSignedMediaUrl(thumbnailKey)
        : null;
    return { ...post, media: { ...media, publicUrl, thumbnailUrl } };
  };
  const withSignedAvatar = async <T extends { profile: { avatarKey: string | null } | null }>(user: T) => {
    if (!user.profile) return user;
    const { avatarKey, ...profile } = user.profile;
    return {
      ...user,
      profile: { ...profile, avatarUrl: avatarKey ? await getSignedMediaUrl(avatarKey) : null },
    };
  };
  const withSignedPost = async <T extends {
    media: { objectKey: string; thumbnailKey: string | null; mediaType: "IMAGE" | "VIDEO" | "VOICE" };
    user: { profile: { avatarKey: string | null } | null };
  }>(post: T) => {
    const [postWithMedia, user] = await Promise.all([
      withSignedMediaUrls(post),
      withSignedAvatar(post.user),
    ]);
    return { ...postWithMedia, user };
  };

  router.get("/health", (_req, res) => res.json({ status: "ok" }));

  router.get("/notifications", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const query = notificationQuerySchema.parse(req.query);
    const where = {
      recipientId: userId,
      ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
    };
    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: query.limit,
        select: {
          id: true,
          type: true,
          entityId: true,
          message: true,
          readAt: true,
          createdAt: true,
          actor: {
            select: {
              id: true,
              username: true,
              profile: { select: { fullName: true } },
            },
          },
        },
      }),
      prisma.notification.count({ where: { recipientId: userId, readAt: null } }),
    ]);
    res.json({ notifications, unreadCount });
  });

  router.patch("/notifications/read", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const result = await prisma.notification.updateMany({
      where: { recipientId: userId, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ markedRead: result.count });
  });

  router.patch("/notifications/:id/read", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const notificationId = z.string().min(1).max(128).parse(req.params.id);
    const result = await prisma.notification.updateMany({
      where: { id: notificationId, recipientId: userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 0) {
      const notification = await prisma.notification.findFirst({
        where: { id: notificationId, recipientId: userId },
        select: { id: true },
      });
      if (!notification) {
        res.status(404).json({ error: "Notification not found." });
        return;
      }
    }
    res.status(204).end();
  });

  router.get("/rtc/ice-servers", requireAuth, (req, res) => {
    const { userId } = authOf(req);
    try {
      res.json({
        iceServers: createIceServers(userId, {
          urls: process.env.TURN_URLS,
          sharedSecret: process.env.TURN_SHARED_SECRET,
        }),
      });
    } catch (error) {
      if (error instanceof TurnConfigurationError) {
        console.error("WebRTC TURN configuration error:", error.message);
        res.status(503).json({ error: "Video calling is temporarily unavailable." });
        return;
      }
      throw error;
    }
  });

  router.post("/auth/guest", async (_req, res) => {
    const guestSuffix = randomBytes(8).toString("hex");
    const username = `guest_${guestSuffix}`;
    const { user, issued } = await prisma.$transaction(async (transaction) => {
      const createdUser = await transaction.user.create({
        data: {
          username,
          profile: { create: { fullName: `Guest ${guestSuffix.slice(-4)}` } },
        },
        select: { id: true, email: true, username: true, role: true, profile: true },
      });
      const session = issueToken(createdUser.id);
      await transaction.session.create({
        data: { id: session.sessionId, userId: createdUser.id, expiresAt: session.expiresAt },
      });
      return { user: createdUser, issued: session };
    });
    res.status(201).json({ token: issued.token, user: await withSignedAvatar(user) });
  });

  router.post("/auth/register", async (req, res) => {
    const input = registerSchema.parse(req.body);
    const passwordHash = await bcrypt.hash(input.password, 12);
    const user = await prisma.user.create({
      data: {
        email: input.email,
        username: input.username,
        passwordHash,
        profile: { create: { fullName: input.fullName } },
      },
      select: { id: true, email: true, username: true, role: true, profile: true },
    });
    const issued = issueToken(user.id);
    await prisma.session.create({
      data: { id: issued.sessionId, userId: user.id, expiresAt: issued.expiresAt },
    });
    res.status(201).json({ token: issued.token, user: await withSignedAvatar(user) });
  });

  router.post("/auth/password/forgot", async (req, res) => {
    const input = forgotPasswordSchema.parse(req.body);
    try {
      getSmtpConfiguration();
    } catch (error) {
      if (error instanceof EmailConfigurationError) {
        res.status(503).json({ error: error.message });
        return;
      }
      throw error;
    }

    const genericResponse = {
      message: "If an account exists for that email, reset instructions will be sent.",
    };
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, disabledAt: true },
    });
    if (!user?.email || user.disabledAt) {
      res.status(202).json(genericResponse);
      return;
    }

    const now = new Date();
    const recentRequests = await prisma.passwordResetToken.count({
      where: { userId: user.id, createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
    });
    if (recentRequests >= 5) {
      res.status(202).json(genericResponse);
      return;
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await prisma.$transaction(async (transaction) => {
      await transaction.passwordResetToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });
      await transaction.passwordResetToken.deleteMany({
        where: { userId: user.id, expiresAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } },
      });
      await transaction.passwordResetToken.create({
        data: {
          tokenHash,
          userId: user.id,
          requestIpHash: hashIdentifier(req.ip ?? req.socket.remoteAddress ?? "unknown"),
          expiresAt: new Date(now.getTime() + 30 * 60_000),
        },
      });
    });

    const frontendOrigin = process.env.FRONTEND_ORIGIN ?? "http://localhost:5173";
    const resetUrl = new URL("/", frontendOrigin);
    resetUrl.searchParams.set("reset_token", token);
    try {
      await sendPasswordResetEmail(user.email, resetUrl.toString());
    } catch (error) {
      await prisma.passwordResetToken.updateMany({
        where: { tokenHash, usedAt: null },
        data: { usedAt: new Date() },
      });
      console.error("Could not deliver a password reset email:", error);
      res.status(502).json({ error: "Could not send the reset email. Please try again later." });
      return;
    }
    res.status(202).json(genericResponse);
  });

  router.post("/auth/password/reset", async (req, res) => {
    const input = passwordResetSchema.parse(req.body);
    const tokenHash = createHash("sha256").update(input.token).digest("hex");
    const reset = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true },
    });
    const now = new Date();
    if (!reset || reset.usedAt || reset.expiresAt <= now) {
      res.status(400).json({ error: "This password reset link is invalid or has expired." });
      return;
    }

    const passwordHash = await bcrypt.hash(input.password, 12);
    const completed = await prisma.$transaction(async (transaction) => {
      const claimed = await transaction.passwordResetToken.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return false;
      await transaction.user.update({
        where: { id: reset.userId },
        data: { passwordHash },
      });
      await transaction.session.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await transaction.passwordResetToken.updateMany({
        where: { userId: reset.userId, id: { not: reset.id }, usedAt: null },
        data: { usedAt: now },
      });
      return true;
    });
    if (!completed) {
      res.status(400).json({ error: "This password reset link is invalid or has expired." });
      return;
    }
    io.in(`user:${reset.userId}`).disconnectSockets(true);
    res.json({ message: "Password reset complete. Sign in with your new password." });
  });

  router.post("/auth/login", async (req, res) => {
    const input = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    const passwordMatches = user?.passwordHash ? await bcrypt.compare(input.password, user.passwordHash) : false;
    if (!user || !passwordMatches) {
      res.status(401).json({ error: "Email or password is incorrect." });
      return;
    }
    if (user.disabledAt) {
      res.status(403).json({ error: "This account is suspended." });
      return;
    }

    const issued = issueToken(user.id);
    await prisma.session.create({
      data: { id: issued.sessionId, userId: user.id, expiresAt: issued.expiresAt },
    });
    const userView = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { id: true, email: true, username: true, role: true, profile: true },
    });
    res.json({ token: issued.token, user: await withSignedAvatar(userView) });
  });

  router.post("/auth/otp/request", async (req, res) => {
    const input = otpRequestSchema.parse(req.body);
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const ipHash = hashIdentifier(req.ip ?? req.socket.remoteAddress ?? "unknown");
    const [phoneCount, ipCount, lastRequest] = await Promise.all([
      prisma.otpVerification.count({ where: { phoneNumber: input.phoneNumber, createdAt: { gte: hourAgo } } }),
      prisma.otpVerification.count({ where: { requestIpHash: ipHash, createdAt: { gte: hourAgo } } }),
      prisma.otpVerification.findFirst({
        where: { phoneNumber: input.phoneNumber, createdAt: { gte: new Date(now.getTime() - 60_000) } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);
    if (phoneCount >= 5 || ipCount >= 20 || lastRequest) {
      const retrySeconds = lastRequest
        ? Math.max(1, Math.ceil((lastRequest.createdAt.getTime() + 60_000 - now.getTime()) / 1000))
        : 3600;
      res.setHeader("Retry-After", String(retrySeconds));
      res.status(429).json({ error: "OTP request limit reached. Try again later." });
      return;
    }

    let providerRequestId: string;
    try {
      providerRequestId = await sendOtp(input.phoneNumber);
    } catch (error) {
      if (error instanceof OtpProviderError) {
        res.status(error.message.includes("not configured") ? 503 : 502).json({ error: error.message });
        return;
      }
      throw error;
    }

    await prisma.$transaction(async (transaction) => {
      await transaction.otpVerification.updateMany({
        where: { phoneNumber: input.phoneNumber, consumedAt: null },
        data: { consumedAt: now },
      });
      await transaction.otpVerification.create({
        data: {
          phoneNumber: input.phoneNumber,
          intent: input.intent,
          requestIpHash: ipHash,
          providerRequestId,
          expiresAt: new Date(now.getTime() + 5 * 60_000),
        },
      });
    });
    res.status(202).json({ message: "If eligible, an OTP has been sent.", expiresInSeconds: 300 });
  });

  router.post("/auth/otp/verify", async (req, res) => {
    const input = otpVerifySchema.parse(req.body);
    const challenge = await prisma.otpVerification.findFirst({
      where: {
        phoneNumber: input.phoneNumber,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!challenge) {
      res.status(400).json({ error: "OTP is invalid or expired. Request a new code." });
      return;
    }
    if (challenge.intent === "REGISTER" && (!input.username || !input.fullName)) {
      res.status(400).json({ error: "Name and username are required to register with a mobile number." });
      return;
    }

    const attempt = await prisma.otpVerification.updateMany({
      where: {
        id: challenge.id,
        consumedAt: null,
        attempts: { lt: 5 },
        expiresAt: { gt: new Date() },
      },
      data: { attempts: { increment: 1 } },
    });
    if (attempt.count !== 1) {
      res.status(429).json({ error: "OTP attempt limit reached. Request a new code." });
      return;
    }

    let verified: boolean;
    try {
      verified = await verifyOtp(input.phoneNumber, input.otp);
    } catch (error) {
      if (error instanceof OtpProviderError) {
        res.status(error.message.includes("not configured") ? 503 : 502).json({ error: error.message });
        return;
      }
      throw error;
    }
    if (!verified) {
      res.status(401).json({ error: "OTP is incorrect." });
      return;
    }

    const result = await prisma.$transaction(async (transaction) => {
      const consumed = await transaction.otpVerification.updateMany({
        where: { id: challenge.id, consumedAt: null, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() },
      });
      if (consumed.count !== 1) return { status: "expired" as const };

      let user = await transaction.user.findUnique({
        where: { phoneNumber: input.phoneNumber },
        select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true },
      });
      if (challenge.intent === "LOGIN" && !user) return { status: "not_found" as const };
      if (challenge.intent === "REGISTER" && user) return { status: "already_registered" as const };
      if (!user) {
        const username = input.username;
        const fullName = input.fullName;
        if (!username || !fullName) return { status: "registration_details_required" as const };
        user = await transaction.user.create({
          data: {
            phoneNumber: input.phoneNumber,
            username,
            profile: { create: { fullName } },
          },
          select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true },
        });
      }
      if (user.disabledAt) return { status: "suspended" as const };

      const issued = issueToken(user.id);
      await transaction.session.create({
        data: { id: issued.sessionId, userId: user.id, expiresAt: issued.expiresAt },
      });
      await transaction.otpVerification.update({
        where: { id: challenge.id },
        data: { userId: user.id },
      });
      return { status: "ok" as const, token: issued.token, user };
    });
    if (result.status !== "ok") {
      const status = result.status === "suspended" ? 403 : result.status === "expired" ? 400 : 409;
      res.status(status).json({
        error: result.status === "suspended"
          ? "This account is suspended."
          : result.status === "not_found"
            ? "No account is registered with this number."
            : result.status === "already_registered"
              ? "This number already has an account. Sign in instead."
              : result.status === "registration_details_required"
                ? "Name and username are required to register with a mobile number."
              : "OTP is invalid or expired. Request a new code.",
      });
      return;
    }
    res.json({ token: result.token, user: await withSignedAvatar(result.user) });
  });

  router.get("/auth/google", async (_req, res) => {
    try {
      res.redirect(await beginGoogleOAuth(res));
    } catch (error) {
      if (error instanceof GoogleOAuthError) {
        res.status(503).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  router.get("/auth/google/callback", async (req, res) => {
    const frontendOrigin = process.env.FRONTEND_ORIGIN ?? "http://localhost:5173";
    const redirect = new URL(frontendOrigin);
    try {
      if (typeof req.query.error === "string") {
        clearStateCookie(res);
        redirect.searchParams.set("oauth_error", "cancelled");
      } else {
        const code = await finishGoogleOAuth(req, res);
        redirect.searchParams.set("oauth_code", code);
      }
    } catch (error) {
      clearStateCookie(res);
      console.error("Google OAuth callback failed:", error);
      redirect.searchParams.set("oauth_error", "sign_in_failed");
    }
    res.redirect(redirect.toString());
  });

  router.post("/auth/google/exchange", async (req, res) => {
    const { code } = z.object({ code: z.string().min(32).max(128) }).parse(req.body);
    const codeId = hashIdentifier(code);
    const now = new Date();
    const result = await prisma.$transaction(async (transaction) => {
      const loginCode = await transaction.oAuthLoginCode.findUnique({
        where: { id: codeId },
        select: {
          userId: true,
          expiresAt: true,
          usedAt: true,
          user: { select: { id: true, email: true, username: true, role: true, disabledAt: true, profile: true } },
        },
      });
      if (!loginCode || loginCode.usedAt || loginCode.expiresAt <= now) return null;
      const claimed = await transaction.oAuthLoginCode.updateMany({
        where: { id: codeId, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return null;
      if (loginCode.user.disabledAt) return { suspended: true as const };
      const issued = issueToken(loginCode.userId);
      await transaction.session.create({
        data: { id: issued.sessionId, userId: loginCode.userId, expiresAt: issued.expiresAt },
      });
      return { suspended: false as const, token: issued.token, user: loginCode.user };
    });
    if (!result) {
      res.status(401).json({ error: "Google sign-in code is invalid or expired." });
      return;
    }
    if (result.suspended) {
      res.status(403).json({ error: "This account is suspended." });
      return;
    }
    res.json({ token: result.token, user: await withSignedAvatar(result.user) });
  });

  router.get("/auth/me", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, username: true, role: true, profile: true },
    });
    res.json({ user: user ? await withSignedAvatar(user) : null });
  });

  router.get("/profile", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        role: true,
        profile: true,
        _count: { select: { followers: true, following: true } },
      },
    });
    if (!user) {
      res.status(404).json({ error: "Profile not found." });
      return;
    }
    res.json({
      user: {
        ...await withSignedAvatar(user),
        isOnline: isUserOnline(io, userId),
      },
    });
  });

  router.patch("/profile", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const input = profileUpdateSchema.parse(req.body);
    const user = await prisma.$transaction(async (transaction) => {
      const account = await transaction.user.update({
        where: { id: userId },
        data: input.username === undefined ? {} : { username: input.username },
        select: { username: true },
      });
      const profileUpdate = {
        ...(input.fullName === undefined ? {} : { fullName: input.fullName }),
        ...(input.bio === undefined ? {} : { bio: input.bio }),
        ...(input.city === undefined ? {} : { city: input.city }),
        ...(input.state === undefined ? {} : { state: input.state }),
        ...(input.isPrivate === undefined ? {} : { isPrivate: input.isPrivate }),
      };
      await transaction.userProfile.upsert({
        where: { userId },
        create: {
          userId,
          fullName: input.fullName ?? account.username,
          ...(input.bio === undefined ? {} : { bio: input.bio }),
          ...(input.city === undefined ? {} : { city: input.city }),
          ...(input.state === undefined ? {} : { state: input.state }),
          ...(input.isPrivate === undefined ? {} : { isPrivate: input.isPrivate }),
        },
        update: profileUpdate,
      });
      return transaction.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          username: true,
          role: true,
          profile: true,
          _count: { select: { followers: true, following: true } },
        },
      });
    });
    res.json({ user: { ...await withSignedAvatar(user), isOnline: isUserOnline(io, userId) } });
  });

  router.post("/profile/avatar", requireAuth, mediaUpload.single("file"), async (req, res) => {
    const { userId } = authOf(req);
    if (!req.file) {
      res.status(400).json({ error: "Select a JPEG or PNG profile photo." });
      return;
    }
    let storedObjects: Awaited<ReturnType<typeof storeMediaObjects>> | undefined;
    try {
      const metadata = await inspectMediaFile(req.file.path);
      if (metadata.mediaType !== "IMAGE") {
        throw new MediaStorageError("Profile photos must be JPEG or PNG images.", 415);
      }
      const account = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { username: true, profile: { select: { fullName: true, avatarKey: true } } },
      });
      storedObjects = await storeMediaObjects(req.file.path, metadata.extension, metadata.contentType);
      const avatarUrl = await getSignedMediaUrl(storedObjects.objectKey);
      await prisma.userProfile.upsert({
        where: { userId },
        create: {
          userId,
          fullName: account.profile?.fullName ?? account.username,
          avatarKey: storedObjects.objectKey,
        },
        update: { avatarKey: storedObjects.objectKey },
      });
      if (account.profile?.avatarKey) {
        try {
          await deleteMediaObjects(account.profile.avatarKey);
        } catch (cleanupError) {
          console.error("Could not remove the previous profile photo:", cleanupError);
        }
      }
      res.json({ avatarUrl });
    } catch (error) {
      if (storedObjects) {
        try {
          await deleteMediaObjects(storedObjects.objectKey);
        } catch (cleanupError) {
          console.error("Could not clean up an incomplete profile photo upload:", cleanupError);
        }
      }
      throw error;
    } finally {
      try {
        await unlink(req.file.path);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
          console.error("Could not remove a temporary profile photo:", error);
        }
      }
    }
  });

  router.delete("/profile/avatar", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const profile = await prisma.userProfile.findUnique({
      where: { userId },
      select: { avatarKey: true },
    });
    if (profile?.avatarKey) {
      await prisma.userProfile.update({ where: { userId }, data: { avatarKey: null } });
      try {
        await deleteMediaObjects(profile.avatarKey);
      } catch (cleanupError) {
        console.error("Could not remove the deleted profile photo from R2:", cleanupError);
      }
    }
    res.status(204).end();
  });

  router.post("/auth/logout", requireAuth, async (req, res) => {
    const { sessionId, userId } = authOf(req);
    await prisma.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
    io.in(`session:${sessionId}`).disconnectSockets(true);
    io.to(`user:${userId}`).emit("session:revoked", { sessionId });
    res.status(204).end();
  });

  router.get("/users/search", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const query = z.string().trim().min(2).max(40).parse(req.query.q);
    const users = await prisma.user.findMany({
      where: {
        id: { not: userId },
        disabledAt: null,
        AND: [
          { profile: { is: { isPrivate: false } } },
          {
            OR: [
              { username: { contains: query, mode: "insensitive" } },
              { profile: { is: { fullName: { contains: query, mode: "insensitive" } } } },
              { profile: { is: { city: { contains: query, mode: "insensitive" } } } },
              { profile: { is: { state: { contains: query, mode: "insensitive" } } } },
            ],
          },
          { blocksInitiated: { none: { blockedId: userId } } },
          { blocksReceived: { none: { blockerId: userId } } },
        ],
      },
      select: {
        id: true,
        username: true,
        profile: { select: { fullName: true, bio: true, city: true, state: true, avatarKey: true } },
        followers: { where: { followerId: userId }, select: { followerId: true }, take: 1 },
      },
      take: 20,
      orderBy: { username: "asc" },
    });
    const userViews = await Promise.all(users.map(async ({ followers, ...user }) => ({
      ...await withSignedAvatar(user),
      isFollowing: followers.length > 0,
    })));
    res.json({ users: userViews });
  });

  router.get("/users/:username", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const username = z.string().min(3).max(24).parse(req.params.username).toLowerCase();
    const target = await prisma.user.findFirst({
      where: { username, disabledAt: null },
      select: {
        id: true,
        username: true,
        profile: true,
        _count: { select: { followers: true, following: true } },
      },
    });
    if (!target) {
      res.status(404).json({ error: "Profile not found." });
      return;
    }
    const blocked = await prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: target.id },
          { blockerId: target.id, blockedId: userId },
        ],
      },
      select: { blockerId: true },
    });
    if (blocked) {
      res.status(404).json({ error: "Profile not found." });
      return;
    }
    const isOwner = target.id === userId;
    const visible = isOwner || !target.profile?.isPrivate;
    const follow = isOwner ? null : await prisma.follow.findUnique({
      where: { followerId_followedId: { followerId: userId, followedId: target.id } },
      select: { followerId: true },
    });
    const visibleProfile = visible ? (await withSignedAvatar(target)).profile : null;
    res.json({
      user: {
        id: target.id,
        username: target.username,
        profile: visibleProfile,
        isPrivate: Boolean(target.profile?.isPrivate),
        isFollowing: Boolean(follow),
        followerCount: visible ? target._count.followers : null,
        followingCount: visible ? target._count.following : null,
        isOnline: isUserOnline(io, target.id),
      },
    });
  });

  router.post("/users/:id/follow", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const targetId = z.string().min(1).parse(req.params.id);
    if (targetId === userId) {
      res.status(400).json({ error: "You cannot follow yourself." });
      return;
    }
    const target = await prisma.user.findFirst({
      where: { id: targetId, disabledAt: null, profile: { is: { isPrivate: false } } },
      select: { id: true },
    });
    if (!target) {
      res.status(404).json({ error: "Public profile not found." });
      return;
    }
    const blocked = await prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: target.id },
          { blockerId: target.id, blockedId: userId },
        ],
      },
      select: { blockerId: true },
    });
    if (blocked) {
      res.status(403).json({ error: "This profile is not available." });
      return;
    }
    const notification = await prisma.$transaction(async (transaction) => {
      const created = await transaction.follow.createMany({
        data: { followerId: userId, followedId: target.id },
        skipDuplicates: true,
      });
      if (created.count === 0) return null;
      return createNotification(transaction, {
        recipientId: target.id,
        actorId: userId,
        type: "FOLLOW",
      });
    });
    if (notification) publishNotification(io, target.id, notification);
    res.status(204).end();
  });

  router.delete("/users/:id/follow", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const targetId = z.string().min(1).parse(req.params.id);
    await prisma.follow.deleteMany({ where: { followerId: userId, followedId: targetId } });
    res.status(204).end();
  });

  router.get("/feed", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const query = feedQuerySchema.parse(req.query);
    const posts = await prisma.post.findMany({
      where: {
        OR: [
          { userId },
          { user: { followers: { some: { followerId: userId } } } },
        ],
        ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: query.limit,
      select: {
        id: true,
        userId: true,
        caption: true,
        shareCount: true,
        createdAt: true,
        user: { select: { username: true, profile: { select: { fullName: true, avatarKey: true } } } },
        media: { select: { objectKey: true, thumbnailKey: true, contentType: true, mediaType: true, sizeBytes: true } },
        likes: { where: { userId }, select: { userId: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });
    const result = await Promise.all(posts.map(async ({ likes, ...post }) => ({
      ...await withSignedPost(post),
      isLiked: likes.length > 0,
    })));
    res.json({ posts: result });
  });

  router.post("/posts", requireAuth, mediaUpload.single("file"), async (req, res) => {
    const { userId } = authOf(req);
    if (!req.file) {
      res.status(400).json({ error: "Select a photo or video to upload." });
      return;
    }

    let thumbnailPath: string | undefined;
    let storedObjects: Awaited<ReturnType<typeof storeMediaObjects>> | undefined;
    try {
      const metadata = await inspectMediaFile(req.file.path);
      const caption = postCaptionSchema.parse(req.body.caption ?? "");
      const postingUser = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { username: true, profile: { select: { fullName: true, avatarKey: true } } },
      });
      const signedPostingUser = await withSignedAvatar(postingUser);
      if (metadata.mediaType === "VIDEO") {
        thumbnailPath = await createVideoThumbnail(req.file.path);
      }
      const uploadedObjects = await storeMediaObjects(
        req.file.path,
        metadata.extension,
        metadata.contentType,
        thumbnailPath,
      );
      storedObjects = uploadedObjects;
      const signedMedia = await withSignedMediaUrls({
        media: {
          objectKey: storedObjects.objectKey,
          thumbnailKey: storedObjects.thumbnailKey ?? null,
          mediaType: metadata.mediaType,
        },
      });
      const post = await prisma.post.create({
        data: {
          caption,
          user: { connect: { id: userId } },
          media: {
            create: {
              userId,
              ...storedObjects,
              contentType: metadata.contentType,
              sizeBytes: metadata.sizeBytes,
              mediaType: metadata.mediaType,
            },
          },
        },
        select: {
          id: true,
          userId: true,
          caption: true,
          shareCount: true,
          createdAt: true,
          user: { select: { username: true, profile: { select: { fullName: true, avatarKey: true } } } },
          media: { select: { objectKey: true, thumbnailKey: true, contentType: true, mediaType: true, sizeBytes: true } },
          _count: { select: { likes: true, comments: true } },
        },
      });
      const { objectKey, thumbnailKey, ...media } = post.media;
      res.status(201).json({
        post: {
          ...post,
          user: signedPostingUser,
          media: { ...media, publicUrl: signedMedia.media.publicUrl, thumbnailUrl: signedMedia.media.thumbnailUrl },
          isLiked: false,
        },
      });
    } catch (error) {
      if (storedObjects) {
        try {
          await deleteMediaObjects(storedObjects.objectKey, storedObjects.thumbnailKey);
        } catch (cleanupError) {
          console.error("Could not clean up an incomplete post upload:", cleanupError);
        }
      }
      throw error;
    } finally {
      await Promise.all([req.file.path, ...(thumbnailPath ? [thumbnailPath] : [])].map(async (filePath) => {
        try {
          await unlink(filePath);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            console.error("Could not remove a temporary media file:", error);
          }
        }
      }));
    }
  });

  router.get("/posts/:id", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        userId: true,
        caption: true,
        shareCount: true,
        createdAt: true,
        user: { select: { username: true, profile: { select: { fullName: true, avatarKey: true } } } },
        media: { select: { objectKey: true, thumbnailKey: true, contentType: true, mediaType: true, sizeBytes: true } },
        likes: { where: { userId }, select: { userId: true } },
        _count: { select: { likes: true, comments: true } },
      },
    });
    if (!post) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const { likes, ...postData } = post;
    res.json({ post: { ...await withSignedPost(postData), isLiked: likes.length > 0 } });
  });

  router.get("/posts/:id/comments", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const comments = await prisma.comment.findMany({
      where: { postId },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: {
        id: true,
        content: true,
        createdAt: true,
        user: { select: { id: true, username: true, profile: { select: { fullName: true, avatarKey: true } } } },
      },
    });
    res.json({
      comments: await Promise.all(comments.map(async (comment) => ({
        ...comment,
        user: await withSignedAvatar(comment.user),
      }))),
    });
  });

  router.post("/posts/:id/comments", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const { content } = commentSchema.parse(req.body);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const { comment, notification } = await prisma.$transaction(async (transaction) => {
      const createdComment = await transaction.comment.create({
        data: { postId, userId, content },
        select: {
          id: true,
          content: true,
          createdAt: true,
          user: { select: { id: true, username: true, profile: { select: { fullName: true, avatarKey: true } } } },
        },
      });
      const notification = visiblePost.userId === userId ? null : await createNotification(transaction, {
        recipientId: visiblePost.userId,
        actorId: userId,
        type: "POST_COMMENT",
        entityId: postId,
      });
      return { comment: createdComment, notification };
    });
    if (notification) publishNotification(io, visiblePost.userId, notification);
    res.status(201).json({ comment: { ...comment, user: await withSignedAvatar(comment.user) } });
  });

  router.post("/posts/:id/like", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const { likes, notification } = await prisma.$transaction(async (transaction) => {
      const created = await transaction.like.createMany({
        data: { postId, userId },
        skipDuplicates: true,
      });
      const notification = created.count > 0 && visiblePost.userId !== userId
        ? await createNotification(transaction, {
          recipientId: visiblePost.userId,
          actorId: userId,
          type: "POST_LIKE",
          entityId: postId,
        })
        : null;
      return {
        likes: await transaction.like.count({ where: { postId } }),
        notification,
      };
    });
    if (notification) publishNotification(io, visiblePost.userId, notification);
    res.json({ isLiked: true, likes });
  });

  router.delete("/posts/:id/like", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    await prisma.like.deleteMany({ where: { postId, userId } });
    const likes = await prisma.like.count({ where: { postId } });
    res.json({ isLiked: false, likes });
  });

  router.post("/posts/:id/share", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const visiblePost = await findVisiblePost(postId, userId);
    if (!visiblePost) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    const post = await prisma.post.update({
      where: { id: postId },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true },
    });
    const shareUrl = new URL(process.env.FRONTEND_ORIGIN ?? "http://localhost:5173");
    shareUrl.searchParams.set("post", postId);
    res.json({ shareCount: post.shareCount, url: shareUrl.toString() });
  });

  router.delete("/posts/:id", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const post = await prisma.post.findFirst({
      where: { id: postId, userId },
      select: { media: { select: { id: true, objectKey: true, thumbnailKey: true } } },
    });
    if (!post) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    await deleteMediaObjects(post.media.objectKey, post.media.thumbnailKey);
    await prisma.mediaFile.delete({ where: { id: post.media.id } });
    res.status(204).end();
  });

  router.post("/reports", requireAuth, async (req, res) => {
    const { userId: reporterId } = authOf(req);
    const input = createReportSchema.parse(req.body);
    let reportedUserId: string | null = null;
    let postId: string | null = null;

    if (input.targetType === "USER") {
      if (input.targetId === reporterId) {
        res.status(400).json({ error: "You cannot report your own account." });
        return;
      }
      const target = await prisma.user.findFirst({
        where: { id: input.targetId, disabledAt: null },
        select: { id: true },
      });
      if (!target) {
        res.status(404).json({ error: "User not found." });
        return;
      }
      reportedUserId = target.id;
    } else {
      const target = await findVisiblePost(input.targetId, reporterId);
      if (!target) {
        res.status(404).json({ error: "Post not found." });
        return;
      }
      if (target.userId === reporterId) {
        res.status(400).json({ error: "You cannot report your own post." });
        return;
      }
      postId = target.id;
      reportedUserId = target.userId;
    }

    const report = await prisma.report.upsert({
      where: {
        reporterId_targetType_targetId: {
          reporterId,
          targetType: input.targetType,
          targetId: input.targetId,
        },
      },
      create: {
        reporterId,
        targetType: input.targetType,
        targetId: input.targetId,
        reason: input.reason,
        details: input.details || null,
        reportedUserId,
        postId,
      },
      update: {},
      select: { id: true, status: true, createdAt: true },
    });
    res.status(201).json({ report });
  });

  router.get("/random/preferences", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const profile = await prisma.userProfile.findUniqueOrThrow({
      where: { userId },
      select: { randomPreference: true },
    });
    res.json({ preference: profile.randomPreference });
  });

  router.put("/random/preferences", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const { preference } = randomPreferenceSchema.parse(req.body);
    const profile = await prisma.userProfile.update({
      where: { userId },
      data: { randomPreference: preference },
      select: { randomPreference: true },
    });
    res.json({ preference: profile.randomPreference });
  });

  router.get("/random/current", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const [match, queue, profile] = await Promise.all([
      prisma.randomMatch.findFirst({
        where: {
          status: "ACTIVE",
          OR: [{ firstUserId: userId }, { secondUserId: userId }],
        },
        select: {
          id: true,
          conversationId: true,
          firstUser: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
          secondUser: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
        },
      }),
      prisma.randomQueue.findFirst({
        where: { userId, lastHeartbeatAt: { gte: new Date(Date.now() - 5 * 60_000) } },
        select: { userId: true },
      }),
      prisma.userProfile.findUniqueOrThrow({
        where: { userId },
        select: { randomPreference: true },
      }),
    ]);
    if (!match) {
      res.json({ match: null, waiting: Boolean(queue), preference: profile.randomPreference });
      return;
    }
    const otherUser = match.firstUser.id === userId ? match.secondUser : match.firstUser;
    res.json({
      match: { id: match.id, conversationId: match.conversationId, otherUser },
      waiting: false,
      preference: profile.randomPreference,
    });
  });

  router.post("/random/heartbeat", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const now = new Date();
    const refreshed = await prisma.randomQueue.updateMany({
      where: {
        userId,
        lastHeartbeatAt: { gte: new Date(now.getTime() - 5 * 60_000) },
      },
      data: { lastHeartbeatAt: now },
    });
    if (refreshed.count === 0) {
      await prisma.randomQueue.deleteMany({ where: { userId } });
      res.json({ waiting: false });
      return;
    }
    res.json({ waiting: true });
  });

  router.post("/random/connect", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const input = randomQueueSchema.parse(req.body ?? {});
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 1)::text) AS lock_acquired`;
      const currentUser = await transaction.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, username: true, profile: { select: { state: true, randomPreference: true } } },
      });
      const preference = input.preference ?? currentUser.profile?.randomPreference ?? "ANYWHERE";
      if (input.preference && input.preference !== currentUser.profile?.randomPreference) {
        await transaction.userProfile.update({
          where: { userId },
          data: { randomPreference: input.preference },
        });
      }
      const activeMatch = await transaction.randomMatch.findFirst({
        where: { status: "ACTIVE", OR: [{ firstUserId: userId }, { secondUserId: userId }] },
        select: {
          id: true,
          conversationId: true,
          firstUser: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
          secondUser: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
        },
      });
      if (activeMatch) {
        return {
          status: "MATCHED" as const,
          ownUsername: currentUser.username,
          match: {
            id: activeMatch.id,
            conversationId: activeMatch.conversationId,
            otherUser: activeMatch.firstUser.id === userId ? activeMatch.secondUser : activeMatch.firstUser,
          },
        };
      }

      const currentState = currentUser.profile?.state?.trim().toLowerCase() ?? null;
      if (preference === "SAME_STATE" && !currentState) {
        return { status: "STATE_REQUIRED" as const };
      }

      const now = new Date();
      await transaction.randomQueue.deleteMany({
        where: { lastHeartbeatAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
      });
      await transaction.randomQueue.upsert({
        where: { userId },
        create: { userId, preference, state: currentState, joinedAt: now, lastHeartbeatAt: now },
        update: { preference, state: currentState, joinedAt: now, lastHeartbeatAt: now },
      });
      const candidates = await transaction.randomQueue.findMany({
        where: {
          userId: { not: userId },
          lastHeartbeatAt: { gte: new Date(now.getTime() - 5 * 60_000) },
          user: {
            disabledAt: null,
            blocksInitiated: { none: { blockedId: userId } },
            blocksReceived: { none: { blockerId: userId } },
          },
        },
        orderBy: { joinedAt: "asc" },
        take: 100,
        select: {
          userId: true,
          preference: true,
          state: true,
          user: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
        },
      });
      const previousMatches = await transaction.randomMatch.findMany({
        where: { OR: [{ firstUserId: userId }, { secondUserId: userId }] },
        select: { firstUserId: true, secondUserId: true },
      });
      const previousUsers = new Set(previousMatches.map((match) =>
        match.firstUserId === userId ? match.secondUserId : match.firstUserId,
      ));
      const candidate = candidates.find((item) => {
        return isRandomCandidateCompatible(
          preference,
          item.preference,
          currentState,
          item.state,
          previousUsers.has(item.userId),
        );
      });
      if (!candidate) return { status: "WAITING" as const };

      const [firstUserId, secondUserId] = userId < candidate.userId
        ? [userId, candidate.userId]
        : [candidate.userId, userId];
      const conversation = await transaction.conversation.create({
        data: {
          type: "PRIVATE",
          members: { create: [{ userId }, { userId: candidate.userId }] },
        },
        select: { id: true },
      });
      const match = await transaction.randomMatch.create({
        data: { firstUserId, secondUserId, conversationId: conversation.id },
        select: { id: true },
      });
      await transaction.randomQueue.deleteMany({ where: { userId: { in: [userId, candidate.userId] } } });
      return {
        status: "MATCHED" as const,
        ownUsername: currentUser.username,
        match: { id: match.id, conversationId: conversation.id, otherUser: candidate.user },
      };
    });
    if (result.status === "STATE_REQUIRED") {
      res.status(400).json({ error: "Set your state in your profile before matching within your state." });
      return;
    }
    if (result.status === "WAITING") {
      res.json({ status: "WAITING" });
      return;
    }
    const payload = {
      id: result.match.id,
      conversationId: result.match.conversationId,
      otherUser: result.match.otherUser,
    };
    io.to(`user:${userId}`).emit("random:matched", payload);
    io.to(`user:${result.match.otherUser.id}`).emit("random:matched", {
      id: result.match.id,
      conversationId: result.match.conversationId,
      otherUser: { id: userId, username: result.ownUsername },
    });
    res.json({ status: "MATCHED", match: payload });
  });

  router.delete("/random/queue", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    await prisma.randomQueue.deleteMany({ where: { userId } });
    res.status(204).end();
  });

  router.post("/random/:id/end", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const matchId = z.string().min(1).parse(req.params.id);
    const match = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 1)::text) AS lock_acquired`;
      const current = await transaction.randomMatch.findUnique({
        where: { id: matchId },
        select: { id: true, firstUserId: true, secondUserId: true, status: true },
      });
      if (!current || (current.firstUserId !== userId && current.secondUserId !== userId)) return null;
      if (current.status === "ACTIVE") {
        await transaction.randomMatch.update({
          where: { id: current.id },
          data: { status: "ENDED", endedAt: new Date() },
        });
      }
      await transaction.randomQueue.deleteMany({ where: { userId: { in: [current.firstUserId, current.secondUserId] } } });
      return current;
    });
    if (!match) {
      res.status(404).json({ error: "Random connection not found." });
      return;
    }
    io.to(`user:${match.firstUserId}`).to(`user:${match.secondUserId}`).emit("random:ended", {
      id: match.id,
      endedBy: userId,
    });
    res.json({ status: match.status === "ACTIVE" ? "ENDED" : match.status });
  });

  router.post("/random/:id/skip", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const matchId = z.string().min(1).parse(req.params.id);
    const match = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 1)::text) AS lock_acquired`;
      const current = await transaction.randomMatch.findUnique({
        where: { id: matchId },
        select: { id: true, firstUserId: true, secondUserId: true, status: true },
      });
      if (!current || (current.firstUserId !== userId && current.secondUserId !== userId)) return null;
      if (current.status === "ACTIVE") {
        await transaction.randomMatch.update({
          where: { id: current.id },
          data: { status: "SKIPPED", endedAt: new Date() },
        });
      }
      await transaction.randomQueue.deleteMany({ where: { userId: { in: [current.firstUserId, current.secondUserId] } } });
      return current;
    });
    if (!match) {
      res.status(404).json({ error: "Random connection not found." });
      return;
    }
    io.to(`user:${match.firstUserId}`).to(`user:${match.secondUserId}`).emit("random:ended", {
      id: match.id,
      endedBy: userId,
    });
    res.json({ status: match.status === "ACTIVE" ? "SKIPPED" : match.status });
  });

  router.get("/rooms", requireAuth, async (_req, res) => {
    const rooms = await prisma.conversation.findMany({
      where: { type: "PUBLIC" },
      select: {
        id: true,
        name: true,
        _count: { select: { members: true, messages: true } },
      },
      orderBy: { name: "asc" },
    });
    res.json({ rooms });
  });

  router.post("/rooms/:id/join", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const roomId = z.string().min(1).parse(req.params.id);
    const room = await prisma.conversation.findFirst({
      where: { id: roomId, type: "PUBLIC" },
      select: { id: true },
    });
    if (!room) {
      res.status(404).json({ error: "Public room not found." });
      return;
    }
    await prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: room.id, userId } },
      create: { conversationId: room.id, userId },
      update: {},
    });
    res.json({ roomId: room.id });
  });

  router.get("/conversations", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const conversations = await prisma.conversation.findMany({
      where: { members: { some: { userId } } },
      select: {
        id: true,
        type: true,
        name: true,
        members: {
          select: {
            userId: true,
            lastReadAt: true,
            user: { select: { username: true, profile: { select: { fullName: true, avatarKey: true } } } },
          },
        },
        messages: {
          take: 1,
          orderBy: { createdAt: "desc" },
          select: { id: true, content: true, createdAt: true, senderId: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({
      conversations: await Promise.all(conversations.map(async (conversation) => ({
        ...conversation,
        members: await Promise.all(conversation.members.map(async (member) => ({
          ...member,
          user: await withSignedAvatar(member.user),
        }))),
      }))),
    });
  });

  router.post("/conversations/direct", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const input = z.object({ userId: z.string().min(1) }).parse(req.body);
    if (input.userId === userId) {
      res.status(400).json({ error: "You cannot start a conversation with yourself." });
      return;
    }
    const other = await prisma.user.findFirst({
      where: { id: input.userId, disabledAt: null },
      select: { id: true, profile: { select: { isPrivate: true } } },
    });
    if (!other) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    if (other.profile?.isPrivate) {
      res.status(403).json({ error: "This account is not accepting new conversations." });
      return;
    }
    const block = await prisma.blockedUser.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: other.id },
          { blockerId: other.id, blockedId: userId },
        ],
      },
    });
    if (block) {
      res.status(403).json({ error: "This conversation is not available." });
      return;
    }

    const existing = await prisma.conversation.findFirst({
      where: {
        type: "PRIVATE",
        members: { some: { userId } },
        AND: [{ members: { some: { userId: other.id } } }],
      },
      select: { id: true, members: { select: { userId: true } } },
    });
    const exactExisting = existing?.members.length === 2 ? existing : null;
    const conversation =
      exactExisting ??
      (await prisma.conversation.create({
        data: {
          type: "PRIVATE",
          members: { create: [{ userId }, { userId: other.id }] },
        },
        select: { id: true },
      }));
    res.status(exactExisting ? 200 : 201).json({ conversationId: conversation.id });
  });

  router.get("/conversations/:id/messages/search", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const conversationId = z.string().min(1).parse(req.params.id);
    const query = messageSearchSchema.parse(req.query);
    const membership = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: { conversationId: true },
    });
    if (!membership) {
      res.status(404).json({ error: "Conversation not found." });
      return;
    }
    const messages = await prisma.message.findMany({
      where: {
        conversationId: membership.conversationId,
        deletedAt: null,
        content: { contains: query.q, mode: "insensitive" },
      },
      orderBy: { createdAt: "desc" },
      take: query.limit,
      select: chatMessageSelect,
    });
    res.json({ messages: await Promise.all(messages.map(presentChatMessage)) });
  });

  router.get("/conversations/:id/messages", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const conversationId = z.string().min(1).parse(req.params.id);
    const query = messageQuerySchema.parse(req.query);
    const membership = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: { conversationId: true },
    });
    if (!membership) {
      res.status(404).json({ error: "Conversation not found." });
      return;
    }
    const messages = await prisma.message.findMany({
      where: {
        conversationId: membership.conversationId,
        deletedAt: null,
        ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: query.limit,
      select: chatMessageSelect,
    });
    res.json({ messages: await Promise.all(messages.reverse().map(presentChatMessage)) });
  });

  router.post("/conversations/:id/attachments", requireAuth, chatMediaUpload.single("file"), async (req, res) => {
    const { userId } = authOf(req);
    const conversationId = z.string().min(1).parse(req.params.id);
    if (!req.file) {
      res.status(400).json({ error: "Select a photo or video to send." });
      return;
    }

    let thumbnailPath: string | undefined;
    let storedObjects: Awaited<ReturnType<typeof storeMediaObjects>> | undefined;
    try {
      const input = chatAttachmentSchema.parse({
        caption: req.body.caption ?? "",
        ...(req.body.parentMessageId ? { parentMessageId: req.body.parentMessageId } : {}),
      });
      const metadata = await inspectMediaFile(req.file.path);
      const conversation = await prisma.conversation.findFirst({
        where: { id: conversationId, members: { some: { userId } } },
        select: { id: true, type: true, members: { select: { userId: true } } },
      });
      if (!conversation) {
        res.status(404).json({ error: "Conversation not found." });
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
          res.status(403).json({ error: "This conversation is not available." });
          return;
        }
      }
      const parentMessage = input.parentMessageId
        ? await prisma.message.findFirst({
          where: { id: input.parentMessageId, conversationId: conversation.id, deletedAt: null },
          select: { id: true },
        })
        : null;
      if (input.parentMessageId && !parentMessage) {
        res.status(404).json({ error: "The message you are replying to is not available." });
        return;
      }

      if (metadata.mediaType === "VIDEO") {
        thumbnailPath = await createVideoThumbnail(req.file.path);
      }
      const uploadedObjects = await storeMediaObjects(
        req.file.path,
        metadata.extension,
        metadata.contentType,
        thumbnailPath,
      );
      storedObjects = uploadedObjects;
      const messageContent = input.caption || (metadata.mediaType === "VIDEO" ? "Video" : "Photo");
      const created = await prisma.$transaction(async (transaction) => {
        const newMessage = await transaction.message.create({
          data: {
            conversationId: conversation.id,
            senderId: userId,
            content: messageContent,
            parentMessageId: parentMessage?.id,
          },
          select: { id: true },
        });
        await transaction.mediaFile.create({
          data: {
            userId,
            messageId: newMessage.id,
            objectKey: uploadedObjects.objectKey,
            thumbnailKey: uploadedObjects.thumbnailKey ?? null,
            contentType: metadata.contentType,
            sizeBytes: metadata.sizeBytes,
            mediaType: metadata.mediaType,
          },
        });
        const message = await transaction.message.findUniqueOrThrow({
          where: { id: newMessage.id },
          select: chatMessageSelect,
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
        return { message, notifications };
      });
      const message = await presentChatMessage(created.message);
      io.to(`conversation:${conversation.id}`).emit("message:new", message);
      for (const { recipientId, notification } of created.notifications) {
        publishNotification(io, recipientId, notification);
      }
      res.status(201).json({ message });
    } catch (error) {
      if (error instanceof MediaStorageError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      if (storedObjects) {
        try {
          await deleteMediaObjects(storedObjects.objectKey, storedObjects.thumbnailKey);
        } catch (cleanupError) {
          console.error("Could not clean up an incomplete chat attachment upload:", cleanupError);
        }
      }
      throw error;
    } finally {
      for (const pathToRemove of [req.file.path, thumbnailPath].filter((path): path is string => Boolean(path))) {
        try {
          await unlink(pathToRemove);
        } catch (cleanupError) {
          if (!(cleanupError instanceof Error && "code" in cleanupError && cleanupError.code === "ENOENT")) {
            console.error("Could not remove a temporary chat attachment file:", cleanupError);
          }
        }
      }
    }
  });

  router.post("/conversations/:id/voice", requireAuth, voiceUpload.single("file"), async (req, res) => {
    const { userId } = authOf(req);
    const conversationId = z.string().min(1).parse(req.params.id);
    if (!req.file) {
      res.status(400).json({ error: "Record a voice message before sending." });
      return;
    }

    let objectKey: string | undefined;
    try {
      const recording = await inspectVoiceRecording(req.file.path);
      const parentMessageId = req.body.parentMessageId
        ? z.string().min(1).max(128).parse(req.body.parentMessageId)
        : undefined;
      const conversation = await prisma.conversation.findFirst({
        where: {
          id: conversationId,
          members: { some: { userId } },
        },
        select: { id: true, type: true, members: { select: { userId: true } } },
      });
      if (!conversation) {
        res.status(404).json({ error: "Conversation not found." });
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
          res.status(403).json({ error: "This conversation is not available." });
          return;
        }
      }
      const parentMessage = parentMessageId
        ? await prisma.message.findFirst({
          where: { id: parentMessageId, conversationId: conversation.id, deletedAt: null },
          select: { id: true },
        })
        : null;
      if (parentMessageId && !parentMessage) {
        res.status(404).json({ error: "The message you are replying to is not available." });
        return;
      }

      const stored = await storeMediaObjects(req.file.path, recording.extension, recording.contentType);
      objectKey = stored.objectKey;
      const { message, notifications } = await prisma.$transaction(async (transaction) => {
        const created = await transaction.message.create({
          data: {
            conversationId: conversation.id,
            senderId: userId,
            content: "Voice message",
            parentMessageId: parentMessage?.id,
          },
          select: { id: true },
        });
        await transaction.mediaFile.create({
          data: {
            userId,
            objectKey: stored.objectKey,
            contentType: recording.contentType,
            sizeBytes: recording.sizeBytes,
            mediaType: "VOICE",
            messageId: created.id,
          },
        });
        const message = await transaction.message.findUniqueOrThrow({
          where: { id: created.id },
          select: chatMessageSelect,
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
        return { message, notifications };
      });
      const result = await presentChatMessage(message);
      result.voiceMedia = result.voiceMedia
        ? { ...result.voiceMedia, durationSeconds: recording.durationSeconds }
        : null;
      io.to(`conversation:${conversation.id}`).emit("message:new", result);
      for (const { recipientId, notification } of notifications) {
        publishNotification(io, recipientId, notification);
      }
      res.status(201).json({ message: result });
    } catch (error) {
      if (error instanceof VoiceRecordingError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      if (objectKey) {
        try {
          await deleteMediaObjects(objectKey);
        } catch (cleanupError) {
          console.error("Could not clean up an incomplete voice message upload:", cleanupError);
        }
      }
      throw error;
    } finally {
      try {
        await unlink(req.file.path);
      } catch (cleanupError) {
        if (!(cleanupError instanceof Error && "code" in cleanupError && cleanupError.code === "ENOENT")) {
          console.error("Could not remove a temporary voice recording:", cleanupError);
        }
      }
    }
  });

  router.patch("/messages/:id", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const messageId = z.string().min(1).parse(req.params.id);
    const { content } = editMessageSchema.parse(req.body);
    const message = await prisma.message.findFirst({
      where: {
        id: messageId,
        senderId: userId,
        deletedAt: null,
        conversation: { members: { some: { userId } } },
      },
      select: { id: true, conversationId: true, mediaFiles: { select: { id: true } } },
    });
    if (!message) {
      res.status(404).json({ error: "Message not found." });
      return;
    }
    if (message.mediaFiles.length > 0) {
      res.status(400).json({ error: "Messages with media attachments cannot be edited." });
      return;
    }
    const updated = await prisma.message.update({
      where: { id: message.id },
      data: { content, editedAt: new Date() },
      select: chatMessageSelect,
    });
    const result = await presentChatMessage(updated);
    io.to(`conversation:${message.conversationId}`).emit("message:updated", result);
    res.json({ message: result });
  });

  router.delete("/messages/:id", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const messageId = z.string().min(1).parse(req.params.id);
    const message = await prisma.message.findFirst({
      where: {
        id: messageId,
        senderId: userId,
        deletedAt: null,
        conversation: { members: { some: { userId } } },
      },
      select: {
        id: true,
        conversationId: true,
        mediaFiles: { select: { id: true, objectKey: true, thumbnailKey: true } },
      },
    });
    if (!message) {
      res.status(404).json({ error: "Message not found." });
      return;
    }
    const deletedAt = new Date();
    await prisma.$transaction([
      prisma.message.update({
        where: { id: message.id },
        data: { content: "Message deleted", deletedAt },
      }),
      prisma.messageReaction.deleteMany({ where: { messageId: message.id } }),
      prisma.mediaFile.deleteMany({ where: { messageId: message.id } }),
    ]);
    io.to(`conversation:${message.conversationId}`).emit("message:deleted", {
      messageId: message.id,
      content: "Message deleted",
      deletedAt,
    });
    try {
      await Promise.all(message.mediaFiles.map((media) => deleteMediaObjects(media.objectKey, media.thumbnailKey)));
    } catch (error) {
      console.error(`Could not clean up media for deleted message ${message.id}:`, error);
      res.status(500).json({ error: "Message was removed, but attached media cleanup failed." });
      return;
    }
    res.status(204).end();
  });

  router.put("/messages/:id/reactions", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const messageId = z.string().min(1).parse(req.params.id);
    const { emoji, active } = messageReactionSchema.parse(req.body);
    const message = await prisma.message.findFirst({
      where: {
        id: messageId,
        deletedAt: null,
        conversation: { members: { some: { userId } } },
      },
      select: { id: true, conversationId: true },
    });
    if (!message) {
      res.status(404).json({ error: "Message not found." });
      return;
    }
    if (active) {
      await prisma.messageReaction.upsert({
        where: { messageId_userId_emoji: { messageId: message.id, userId, emoji } },
        create: { messageId: message.id, userId, emoji },
        update: {},
      });
    } else {
      await prisma.messageReaction.deleteMany({
        where: { messageId: message.id, userId, emoji },
      });
    }
    io.to(`conversation:${message.conversationId}`).emit("message:reaction", {
      messageId: message.id,
      userId,
      emoji,
      active,
    });
    res.json({ messageId: message.id, userId, emoji, active });
  });

  router.post("/users/:id/block", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const targetId = z.string().min(1).parse(req.params.id);
    if (targetId === userId) {
      res.status(400).json({ error: "You cannot block yourself." });
      return;
    }
    const target = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!target) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    const { activeMatches, activeCalls } = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 1)::text) AS lock_acquired`;
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 2)::text) AS lock_acquired`;
      const matches = await transaction.randomMatch.findMany({
        where: {
          status: "ACTIVE",
          OR: [
            { firstUserId: userId, secondUserId: targetId },
            { firstUserId: targetId, secondUserId: userId },
          ],
        },
        select: { id: true },
      });
      await transaction.blockedUser.upsert({
        where: { blockerId_blockedId: { blockerId: userId, blockedId: targetId } },
        create: { blockerId: userId, blockedId: targetId },
        update: {},
      });
      await transaction.follow.deleteMany({
        where: {
          OR: [
            { followerId: userId, followedId: targetId },
            { followerId: targetId, followedId: userId },
          ],
        },
      });
      await transaction.randomMatch.updateMany({
        where: {
          status: "ACTIVE",
          OR: [
            { firstUserId: userId, secondUserId: targetId },
            { firstUserId: targetId, secondUserId: userId },
          ],
        },
        data: { status: "ENDED", endedAt: new Date() },
      });
      await transaction.randomQueue.deleteMany({ where: { userId: { in: [userId, targetId] } } });
      const calls = await transaction.videoCall.findMany({
        where: {
          status: { in: ["RINGING", "ACCEPTED"] },
          OR: [
            { callerId: userId, calleeId: targetId },
            { callerId: targetId, calleeId: userId },
          ],
        },
        select: { id: true, callerId: true, calleeId: true },
      });
      await transaction.videoCall.updateMany({
        where: { id: { in: calls.map((call) => call.id) }, status: { in: ["RINGING", "ACCEPTED"] } },
        data: { status: "ENDED", endedAt: new Date() },
      });
      return { activeMatches: matches, activeCalls: calls };
    });
    for (const match of activeMatches) {
      io.to(`user:${userId}`).to(`user:${targetId}`).emit("random:ended", {
        id: match.id,
        endedBy: userId,
        reason: "blocked",
      });
    }
    for (const call of activeCalls) {
      io.to(`user:${call.callerId}`).to(`user:${call.calleeId}`).emit("call:ended", {
        callId: call.id,
        endedBy: userId,
        reason: "blocked",
      });
    }
    res.status(204).end();
  });

  router.post("/team/invitations/accept", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const { token } = z.object({ token: z.string().min(32).max(128) }).parse(req.body);
    const invitation = await prisma.teamInvitation.findUnique({
      where: { tokenHash: hashIdentifier(token) },
      select: { id: true, email: true, role: true, permissions: true, expiresAt: true, acceptedAt: true, revokedAt: true },
    });
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true },
    });
    if (!invitation || invitation.expiresAt <= new Date() || invitation.acceptedAt || invitation.revokedAt) {
      res.status(400).json({ error: "This team invitation is invalid, expired, or already used." });
      return;
    }
    if (!user || !user.email || user.email.toLowerCase() !== invitation.email) {
      res.status(403).json({ error: "Sign in with the email address this invitation was sent to." });
      return;
    }
    if (user.role === "OWNER") {
      res.status(403).json({ error: "The Super Owner account cannot accept a team invitation." });
      return;
    }

    const member = await prisma.$transaction(async (transaction) => {
      const claimed = await transaction.teamInvitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) return null;
      await transaction.user.update({ where: { id: userId }, data: { role: "TEAM" } });
      const teamMember = await transaction.teamMember.upsert({
        where: { userId },
        create: { userId, role: invitation.role, permissions: invitation.permissions },
        update: { role: invitation.role, permissions: invitation.permissions },
        select: { id: true, role: true, permissions: true },
      });
      await transaction.auditLog.create({
        data: {
          actorId: userId,
          action: "TEAM_INVITATION_ACCEPTED",
          targetType: "TeamMember",
          targetId: teamMember.id,
          metadata: { invitationId: invitation.id, role: invitation.role, permissions: invitation.permissions },
        },
      });
      return teamMember;
    });
    if (!member) {
      res.status(409).json({ error: "This team invitation has already been used or revoked." });
      return;
    }
    res.json({ member });
  });

  router.get("/team/me", requireAuth, async (req, res) => {
    const { userId } = authOf(req);
    const user = await prisma.user.findFirst({
      where: { id: userId, role: "TEAM", teamMembership: { isNot: null } },
      select: { teamMembership: { select: { role: true, permissions: true, createdAt: true } } },
    });
    if (!user?.teamMembership) {
      res.status(403).json({ error: "Active team membership required." });
      return;
    }
    res.json({ member: user.teamMembership });
  });

  router.get("/owner/team", requireAuth, requireOwner, async (_req, res) => {
    const [members, invitations] = await Promise.all([
      prisma.teamMember.findMany({
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          role: true,
          permissions: true,
          createdAt: true,
          user: { select: { id: true, email: true, username: true, profile: { select: { fullName: true } } } },
        },
      }),
      prisma.teamInvitation.findMany({
        where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        select: { id: true, email: true, role: true, permissions: true, createdAt: true, expiresAt: true },
      }),
    ]);
    res.json({ members, invitations });
  });

  router.post("/owner/team/invitations", requireAuth, requireOwner, async (req, res) => {
    const { userId: actorId } = authOf(req);
    const input = teamInvitationSchema.parse(req.body);
    const existingUser = await prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, role: true },
    });
    if (existingUser?.role === "OWNER") {
      res.status(400).json({ error: "The Super Owner cannot be invited as a team member." });
      return;
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const invitation = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT length(pg_advisory_xact_lock(1732146092, 2)::text) AS lock_acquired`;
      const activeInvitation = await transaction.teamInvitation.findFirst({
        where: {
          email: input.email,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (activeInvitation) return null;
      const created = await transaction.teamInvitation.create({
        data: {
          email: input.email,
          role: input.role,
          permissions: input.permissions,
          tokenHash: hashIdentifier(token),
          invitedById: actorId,
          expiresAt,
        },
        select: { id: true, email: true, role: true, permissions: true, expiresAt: true },
      });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: "TEAM_INVITATION_CREATED",
          targetType: "TeamInvitation",
          targetId: created.id,
          metadata: { email: created.email, role: created.role, permissions: created.permissions },
        },
      });
      return created;
    });
    if (!invitation) {
      res.status(409).json({ error: "An active invitation already exists for this email." });
      return;
    }
    const acceptUrl = new URL("/", process.env.FRONTEND_ORIGIN ?? "http://localhost:5173");
    acceptUrl.searchParams.set("team_invite", token);
    res.status(201).json({ invitation, acceptUrl: acceptUrl.toString() });
  });

  router.delete("/owner/team/invitations/:id", requireAuth, requireOwner, async (req, res) => {
    const { userId: actorId } = authOf(req);
    const invitationId = z.string().min(1).parse(req.params.id);
    const invitation = await prisma.teamInvitation.findFirst({
      where: { id: invitationId, acceptedAt: null, revokedAt: null },
      select: { id: true, email: true, role: true },
    });
    if (!invitation) {
      res.status(404).json({ error: "Active invitation not found." });
      return;
    }
    await prisma.$transaction(async (transaction) => {
      await transaction.teamInvitation.update({ where: { id: invitation.id }, data: { revokedAt: new Date() } });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: "TEAM_INVITATION_REVOKED",
          targetType: "TeamInvitation",
          targetId: invitation.id,
          metadata: { email: invitation.email, role: invitation.role },
        },
      });
    });
    res.status(204).end();
  });

  router.patch("/owner/team/:id", requireAuth, requireOwner, async (req, res) => {
    const { userId: actorId } = authOf(req);
    const memberId = z.string().min(1).parse(req.params.id);
    const input = teamMemberUpdateSchema.parse(req.body);
    const existing = await prisma.teamMember.findUnique({
      where: { id: memberId },
      select: { id: true, userId: true, role: true, permissions: true },
    });
    if (!existing) {
      res.status(404).json({ error: "Team member not found." });
      return;
    }
    const member = await prisma.$transaction(async (transaction) => {
      const updated = await transaction.teamMember.update({
        where: { id: memberId },
        data: { role: input.role, permissions: input.permissions },
        select: { id: true, role: true, permissions: true },
      });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: "TEAM_MEMBER_PERMISSIONS_UPDATED",
          targetType: "TeamMember",
          targetId: memberId,
          metadata: {
            previousRole: existing.role,
            role: input.role,
            previousPermissions: existing.permissions,
            permissions: input.permissions,
          },
        },
      });
      return updated;
    });
    res.json({ member });
  });

  router.delete("/owner/team/:id", requireAuth, requireOwner, async (req, res) => {
    const { userId: actorId } = authOf(req);
    const memberId = z.string().min(1).parse(req.params.id);
    const member = await prisma.teamMember.findUnique({
      where: { id: memberId },
      select: { id: true, userId: true, role: true, user: { select: { username: true } } },
    });
    if (!member) {
      res.status(404).json({ error: "Team member not found." });
      return;
    }
    await prisma.$transaction(async (transaction) => {
      await transaction.teamMember.delete({ where: { id: member.id } });
      await transaction.user.updateMany({
        where: { id: member.userId, role: "TEAM" },
        data: { role: "USER" },
      });
      await transaction.session.updateMany({
        where: { userId: member.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: "TEAM_MEMBER_REMOVED",
          targetType: "TeamMember",
          targetId: member.id,
          metadata: { username: member.user.username, previousRole: member.role },
        },
      });
    });
    io.in(`user:${member.userId}`).disconnectSockets(true);
    res.status(204).end();
  });

  router.get("/owner/overview", requireAuth, requireOwnerPermission("ANALYTICS_VIEW"), async (_req, res) => {
    const [users, activeUsers, messages, publicRooms, privateConversations, openReports] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { disabledAt: null } }),
      prisma.message.count(),
      prisma.conversation.count({ where: { type: "PUBLIC" } }),
      prisma.conversation.count({ where: { type: "PRIVATE" } }),
      prisma.report.count({ where: { status: "OPEN" } }),
    ]);
    res.json({ users, activeUsers, onlineUsers: getOnlineUserCount(io), messages, publicRooms, privateConversations, openReports });
  });

  router.post("/owner/announcements", requireAuth, requireOwner, async (req, res) => {
    const { userId } = authOf(req);
    const { message } = announcementSchema.parse(req.body);
    const recipients = await prisma.user.findMany({
      where: { disabledAt: null },
      select: { id: true },
    });
    const announcementId = randomBytes(16).toString("hex");
    await prisma.$transaction(async (transaction) => {
      if (recipients.length > 0) {
        await transaction.notification.createMany({
          data: recipients.map(({ id }) => ({
            recipientId: id,
            actorId: userId,
            type: "ANNOUNCEMENT" as const,
            entityId: announcementId,
            message,
          })),
        });
      }
      await transaction.auditLog.create({
        data: {
          actorId: userId,
          action: "PLATFORM_ANNOUNCEMENT_SENT",
          targetType: "ANNOUNCEMENT",
          targetId: announcementId,
          metadata: { recipientCount: recipients.length },
        },
      });
    });
    io.emit("notifications:refresh");
    res.status(201).json({ announcementId, recipients: recipients.length });
  });

  router.get("/owner/reports", requireAuth, requireOwnerPermission(["REPORTS_REVIEW", "CONTENT_MODERATE"]), async (req, res) => {
    const status = z.enum(["OPEN", "RESOLVED", "DISMISSED", "ALL"]).default("OPEN").parse(req.query.status);
    const page = z.coerce.number().int().min(1).default(1).parse(req.query.page);
    const reports = await prisma.report.findMany({
      where: status === "ALL" ? {} : { status },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      skip: (page - 1) * 50,
      take: 50,
      select: {
        id: true,
        targetType: true,
        targetId: true,
        reason: true,
        details: true,
        status: true,
        resolutionNote: true,
        createdAt: true,
        resolvedAt: true,
        reporter: { select: { id: true, username: true, profile: { select: { fullName: true } } } },
        reportedUser: { select: { id: true, username: true, role: true, disabledAt: true, profile: { select: { fullName: true } } } },
        post: {
          select: {
            caption: true,
            createdAt: true,
            media: { select: { objectKey: true, thumbnailKey: true, contentType: true, mediaType: true } },
          },
        },
      },
    });
    const result = await Promise.all(reports.map(async (report) => {
      if (!report.post) return { ...report, post: null };
      const { media } = report.post;
      const hasStorageConfig = Boolean(
        process.env.R2_ENDPOINT &&
        process.env.R2_BUCKET &&
        process.env.R2_ACCESS_KEY_ID &&
        process.env.R2_SECRET_ACCESS_KEY,
      );
      return {
        ...report,
        post: {
          caption: report.post.caption,
          createdAt: report.post.createdAt,
          mediaType: media.mediaType,
          contentType: media.contentType,
          previewUrl: hasStorageConfig
            ? await getSignedMediaUrl(media.mediaType === "VIDEO" && media.thumbnailKey ? media.thumbnailKey : media.objectKey)
            : null,
        },
      };
    }));
    res.json({ reports: result, page, status });
  });

  router.patch("/owner/reports/:id", requireAuth, requireOwnerPermission("REPORTS_REVIEW"), async (req, res) => {
    const { userId: actorId } = authOf(req);
    const reportId = z.string().min(1).parse(req.params.id);
    const input = reportStatusSchema.parse(req.body);
    const current = await prisma.report.findUnique({
      where: { id: reportId },
      select: { id: true, status: true },
    });
    if (!current) {
      res.status(404).json({ error: "Report not found." });
      return;
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const report = await transaction.report.update({
        where: { id: reportId },
        data: {
          status: input.status,
          resolutionNote: input.resolutionNote || null,
          reviewedById: actorId,
          resolvedAt: new Date(),
        },
        select: { id: true, status: true, resolvedAt: true },
      });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: input.status === "RESOLVED" ? "REPORT_RESOLVED" : "REPORT_DISMISSED",
          targetType: "Report",
          targetId: reportId,
          metadata: { previousStatus: current.status, resolutionNote: input.resolutionNote ?? null },
        },
      });
      return report;
    });
    res.json({ report: updated });
  });

  router.delete("/owner/posts/:id", requireAuth, requireOwnerPermission("CONTENT_MODERATE"), async (req, res) => {
    const { userId: actorId } = authOf(req);
    const postId = z.string().min(1).parse(req.params.id);
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: { id: true, userId: true, media: { select: { id: true, objectKey: true, thumbnailKey: true } } },
    });
    if (!post) {
      res.status(404).json({ error: "Post not found." });
      return;
    }
    await deleteMediaObjects(post.media.objectKey, post.media.thumbnailKey);
    await prisma.$transaction(async (transaction) => {
      await transaction.mediaFile.delete({ where: { id: post.media.id } });
      await transaction.auditLog.create({
        data: {
          actorId,
          action: "POST_DELETED_BY_OWNER",
          targetType: "Post",
          targetId: post.id,
          metadata: { postOwnerId: post.userId },
        },
      });
    });
    res.status(204).end();
  });

  router.get("/owner/users", requireAuth, requireOwnerPermission("USERS_SUSPEND"), async (req, res) => {
    const page = z.coerce.number().int().min(1).default(1).parse(req.query.page);
    const users = await prisma.user.findMany({
      select: {
        id: true,
        email: true,
        username: true,
        role: true,
        disabledAt: true,
        createdAt: true,
        profile: { select: { fullName: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * 50,
      take: 50,
    });
    res.json({ users, page });
  });

  router.patch("/owner/users/:id/suspension", requireAuth, requireOwnerPermission("USERS_SUSPEND"), async (req, res) => {
    const { userId: actorId } = authOf(req);
    const targetId = z.string().min(1).parse(req.params.id);
    const input = z.object({ suspended: z.boolean() }).parse(req.body);
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });
    if (!target) {
      res.status(404).json({ error: "User not found." });
      return;
    }
    if (target.role === "OWNER") {
      res.status(403).json({ error: "Owner accounts cannot be suspended through this endpoint." });
      return;
    }
    const disabledAt = input.suspended ? new Date() : null;
    await prisma.$transaction(async (transaction) => {
      await transaction.user.update({ where: { id: target.id }, data: { disabledAt } });
      if (input.suspended) {
        await transaction.session.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await transaction.auditLog.create({
        data: {
          actorId,
          action: input.suspended ? "USER_SUSPENDED" : "USER_REACTIVATED",
          targetType: "User",
          targetId: target.id,
        },
      });
    });
    if (input.suspended) io.in(`user:${target.id}`).disconnectSockets(true);
    res.json({ userId: target.id, suspended: input.suspended });
  });

  return router;
}
