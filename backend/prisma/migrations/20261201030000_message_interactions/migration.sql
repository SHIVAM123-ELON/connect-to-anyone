ALTER TABLE "UserProfile"
ADD COLUMN "randomPreference" "RandomPreference" NOT NULL DEFAULT 'ANYWHERE';

ALTER TABLE "Message"
ADD COLUMN "parentMessageId" TEXT;

DROP INDEX "MediaFile_messageId_key";

CREATE TABLE "MessageReaction" (
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" VARCHAR(16) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageReaction_pkey" PRIMARY KEY ("messageId", "userId", "emoji")
);

CREATE INDEX "Message_parentMessageId_idx" ON "Message"("parentMessageId");
CREATE INDEX "MessageReaction_userId_createdAt_idx" ON "MessageReaction"("userId", "createdAt");
CREATE INDEX "MediaFile_messageId_idx" ON "MediaFile"("messageId");

ALTER TABLE "Message"
ADD CONSTRAINT "Message_parentMessageId_fkey"
FOREIGN KEY ("parentMessageId") REFERENCES "Message"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MessageReaction"
ADD CONSTRAINT "MessageReaction_messageId_fkey"
FOREIGN KEY ("messageId") REFERENCES "Message"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MessageReaction"
ADD CONSTRAINT "MessageReaction_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
