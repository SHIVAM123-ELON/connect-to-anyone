-- CreateEnum
CREATE TYPE "RandomPreference" AS ENUM ('ANYWHERE', 'SAME_STATE');

-- CreateEnum
CREATE TYPE "RandomMatchStatus" AS ENUM ('ACTIVE', 'SKIPPED', 'ENDED');

-- CreateTable
CREATE TABLE "RandomQueue" (
    "userId" TEXT NOT NULL,
    "preference" "RandomPreference" NOT NULL DEFAULT 'ANYWHERE',
    "state" TEXT,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RandomQueue_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "RandomMatch" (
    "id" TEXT NOT NULL,
    "firstUserId" TEXT NOT NULL,
    "secondUserId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "status" "RandomMatchStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "RandomMatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RandomQueue_joinedAt_idx" ON "RandomQueue"("joinedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RandomMatch_conversationId_key" ON "RandomMatch"("conversationId");

-- CreateIndex
CREATE INDEX "RandomMatch_status_createdAt_idx" ON "RandomMatch"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RandomMatch_firstUserId_secondUserId_key" ON "RandomMatch"("firstUserId", "secondUserId");

-- AddForeignKey
ALTER TABLE "RandomQueue" ADD CONSTRAINT "RandomQueue_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RandomMatch" ADD CONSTRAINT "RandomMatch_firstUserId_fkey" FOREIGN KEY ("firstUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RandomMatch" ADD CONSTRAINT "RandomMatch_secondUserId_fkey" FOREIGN KEY ("secondUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RandomMatch" ADD CONSTRAINT "RandomMatch_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
