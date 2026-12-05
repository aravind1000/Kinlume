-- CreateEnum
CREATE TYPE "AnonymousIntroductionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVEALED', 'EXPIRED', 'ENDED', 'BLOCKED');

-- ExtendEnum
ALTER TYPE "ReportTargetType" ADD VALUE IF NOT EXISTS 'ANONYMOUS_INTRODUCTION';
ALTER TYPE "ReportTargetType" ADD VALUE IF NOT EXISTS 'CONVERSATION';

-- CreateTable
CREATE TABLE "AnonymousIntroduction" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "pairKey" TEXT NOT NULL,
    "initiatorId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "conversationId" TEXT,
    "relationshipType" "RelationshipType" NOT NULL,
    "sharedContext" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "status" "AnonymousIntroductionStatus" NOT NULL DEFAULT 'PENDING',
    "requestExpiresAt" TIMESTAMP(3) NOT NULL,
    "terminalAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnonymousIntroduction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AnonymousIntroduction_pair_sorted_check" CHECK (
      "pairKey" = LEAST("initiatorId", "recipientId") || ':' || GREATEST("initiatorId", "recipientId")
    ),
    CONSTRAINT "AnonymousIntroduction_distinct_users_check" CHECK ("initiatorId" <> "recipientId"),
    CONSTRAINT "AnonymousIntroduction_duration_check" CHECK ("durationMinutes" BETWEEN 5 AND 30)
);

-- CreateIndex
CREATE UNIQUE INDEX "AnonymousIntroduction_matchId_key" ON "AnonymousIntroduction"("matchId");
CREATE UNIQUE INDEX "AnonymousIntroduction_pairKey_key" ON "AnonymousIntroduction"("pairKey");
CREATE UNIQUE INDEX "AnonymousIntroduction_conversationId_key" ON "AnonymousIntroduction"("conversationId");
CREATE INDEX "AnonymousIntroduction_recipientId_status_createdAt_idx" ON "AnonymousIntroduction"("recipientId", "status", "createdAt");
CREATE INDEX "AnonymousIntroduction_initiatorId_status_createdAt_idx" ON "AnonymousIntroduction"("initiatorId", "status", "createdAt");

-- AddForeignKey
ALTER TABLE "AnonymousIntroduction" ADD CONSTRAINT "AnonymousIntroduction_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnonymousIntroduction" ADD CONSTRAINT "AnonymousIntroduction_initiatorId_fkey" FOREIGN KEY ("initiatorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnonymousIntroduction" ADD CONSTRAINT "AnonymousIntroduction_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnonymousIntroduction" ADD CONSTRAINT "AnonymousIntroduction_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
