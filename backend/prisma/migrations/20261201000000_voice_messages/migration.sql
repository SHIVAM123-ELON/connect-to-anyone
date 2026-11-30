-- Add private voice recordings linked to their conversation message.
ALTER TYPE "MediaType" ADD VALUE 'VOICE';

ALTER TABLE "MediaFile" ADD COLUMN "messageId" TEXT;

CREATE UNIQUE INDEX "MediaFile_messageId_key" ON "MediaFile"("messageId");

ALTER TABLE "MediaFile"
ADD CONSTRAINT "MediaFile_messageId_fkey"
FOREIGN KEY ("messageId") REFERENCES "Message"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
