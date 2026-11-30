import type { Server } from "socket.io";
import type { Prisma } from "../../prisma/generated/prisma/client.js";

const notificationSelect = {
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
} satisfies Prisma.NotificationSelect;

export type NotificationPayload = Prisma.NotificationGetPayload<{
  select: typeof notificationSelect;
}>;

export type NotificationInput = {
  recipientId: string;
  actorId?: string | null;
  type: "MESSAGE" | "FOLLOW" | "POST_LIKE" | "POST_COMMENT" | "VIDEO_CALL" | "ANNOUNCEMENT";
  entityId?: string | null;
  message?: string | null;
};

export async function createNotification(
  transaction: Prisma.TransactionClient,
  input: NotificationInput,
) {
  return transaction.notification.create({
    data: input,
    select: notificationSelect,
  });
}

export function publishNotification(io: Server, recipientId: string, notification: NotificationPayload) {
  io.to(`user:${recipientId}`).emit("notification:new", notification);
}
