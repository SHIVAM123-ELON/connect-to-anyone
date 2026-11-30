CREATE TYPE "VideoCallStatus" AS ENUM ('RINGING', 'ACCEPTED', 'REJECTED', 'ENDED', 'MISSED');

CREATE TABLE "VideoCall" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "calleeId" TEXT NOT NULL,
    "status" "VideoCallStatus" NOT NULL DEFAULT 'RINGING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    CONSTRAINT "VideoCall_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VideoCall_conversationId_createdAt_idx" ON "VideoCall"("conversationId", "createdAt");
CREATE INDEX "VideoCall_callerId_status_createdAt_idx" ON "VideoCall"("callerId", "status", "createdAt");
CREATE INDEX "VideoCall_calleeId_status_createdAt_idx" ON "VideoCall"("calleeId", "status", "createdAt");

ALTER TABLE "VideoCall"
ADD CONSTRAINT "VideoCall_conversationId_fkey"
FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VideoCall"
ADD CONSTRAINT "VideoCall_callerId_fkey"
FOREIGN KEY ("callerId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "VideoCall"
ADD CONSTRAINT "VideoCall_calleeId_fkey"
FOREIGN KEY ("calleeId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
