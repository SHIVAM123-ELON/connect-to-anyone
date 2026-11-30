ALTER TABLE "RandomQueue"
ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);

UPDATE "RandomQueue"
SET "lastHeartbeatAt" = "joinedAt";

ALTER TABLE "RandomQueue"
ALTER COLUMN "lastHeartbeatAt" SET NOT NULL,
ALTER COLUMN "lastHeartbeatAt" SET DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "RandomQueue_lastHeartbeatAt_idx" ON "RandomQueue"("lastHeartbeatAt");
