-- CreateEnum
CREATE TYPE "TeamPermission" AS ENUM ('REPORTS_REVIEW', 'CONTENT_MODERATE', 'USERS_SUSPEND', 'ANALYTICS_VIEW');

-- AlterTable
ALTER TABLE "TeamMember" ADD COLUMN     "permissions" "TeamPermission"[] DEFAULT ARRAY[]::"TeamPermission"[];

-- CreateTable
CREATE TABLE "TeamInvitation" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "TeamRole" NOT NULL,
    "permissions" "TeamPermission"[] DEFAULT ARRAY[]::"TeamPermission"[],
    "tokenHash" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamInvitation_tokenHash_key" ON "TeamInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "TeamInvitation_email_expiresAt_idx" ON "TeamInvitation"("email", "expiresAt");

-- CreateIndex
CREATE INDEX "TeamInvitation_invitedById_createdAt_idx" ON "TeamInvitation"("invitedById", "createdAt");

-- AddForeignKey
ALTER TABLE "TeamInvitation" ADD CONSTRAINT "TeamInvitation_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
