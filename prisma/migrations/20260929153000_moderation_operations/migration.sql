BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';
LOCK TABLE "Report", "ModerationAction", "User", "Session" IN SHARE ROW EXCLUSIVE MODE;

ALTER TYPE "ModerationActionType" ADD VALUE IF NOT EXISTS 'RESTORE_ACCOUNT';
ALTER TYPE "ModerationActionType" ADD VALUE IF NOT EXISTS 'RESTORE_CONTENT';

CREATE TYPE "ModerationDecision" AS ENUM ('ALLOW', 'FLAG', 'HOLD');
CREATE TYPE "ModerationSubjectType" AS ENUM (
  'USER', 'PROFILE', 'PROFILE_GRAPH', 'CONNECTION_REQUEST', 'ANONYMOUS_INTRODUCTION',
  'CONVERSATION', 'MESSAGE', 'POST', 'POST_COMMENT', 'NEED', 'OFFER', 'EXPERT_PROFILE',
  'JOURNEY', 'JOURNEY_POST', 'OPPORTUNITY', 'OPPORTUNITY_APPLICATION', 'CIRCLE',
  'CIRCLE_POST', 'CIRCLE_COMMENT', 'EVENT', 'CONSTELLATION', 'CONSTELLATION_MESSAGE',
  'CONSTELLATION_TASK', 'CONSTELLATION_NOTES', 'STORAGE_OBJECT'
);
CREATE TYPE "ModerationReviewStatus" AS ENUM ('OPEN', 'CLAIMED', 'RESOLVED', 'DISMISSED');
CREATE TYPE "ModerationEvidencePurpose" AS ENUM ('REVIEW', 'QUARANTINE', 'REPORT');
CREATE TYPE "ModerationAppealStatus" AS ENUM ('OPEN', 'UPHELD', 'OVERTURNED', 'MOOT');
CREATE TYPE "AdminElevationScope" AS ENUM ('MODERATION_WRITE', 'APPEAL_RESOLVE', 'LAUNCH_ACCESS_WRITE', 'DEAD_LETTER_RETRY', 'ROLE_WRITE');

ALTER TABLE "Report" ALTER COLUMN "reporterId" DROP NOT NULL;
ALTER TABLE "Report" DROP CONSTRAINT "Report_reporterId_fkey";
ALTER TABLE "Report" ADD CONSTRAINT "Report_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ModerationAction" ALTER COLUMN "actorId" DROP NOT NULL;
ALTER TABLE "ModerationAction" DROP CONSTRAINT "ModerationAction_actorId_fkey";
ALTER TABLE "ModerationAction" ADD CONSTRAINT "ModerationAction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationAction"
  ADD COLUMN "subjectType" "ModerationSubjectType",
  ADD COLUMN "subjectId" TEXT,
  ADD COLUMN "memberReason" TEXT,
  ADD COLUMN "effective" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "reversesActionId" TEXT,
  ADD COLUMN "appealWindowEndsAt" TIMESTAMP(3),
  ADD COLUMN "expiryClaimId" UUID,
  ADD COLUMN "expiryClaimHolderId" TEXT,
  ADD COLUMN "expiryClaimFencingToken" BIGINT,
  ADD COLUMN "expiryClaimedAt" TIMESTAMP(3),
  ADD COLUMN "expiryClaimExpiresAt" TIMESTAMP(3),
  ADD COLUMN "expiryProcessedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "ModerationAction_idempotencyKey_key" ON "ModerationAction"("idempotencyKey");
CREATE UNIQUE INDEX "ModerationAction_reversesActionId_key" ON "ModerationAction"("reversesActionId");
CREATE INDEX "ModerationAction_targetUserId_effective_createdAt_idx" ON "ModerationAction"("targetUserId", "effective", "createdAt");
CREATE INDEX "ModerationAction_subjectType_subjectId_effective_idx" ON "ModerationAction"("subjectType", "subjectId", "effective");
CREATE INDEX "ModerationAction_effective_expiresAt_expiryProcessedAt_idx" ON "ModerationAction"("effective", "expiresAt", "expiryProcessedAt");
CREATE INDEX "ModerationAction_expiryClaimExpiresAt_idx" ON "ModerationAction"("expiryClaimExpiresAt");
ALTER TABLE "ModerationAction" ADD CONSTRAINT "ModerationAction_reversesActionId_fkey" FOREIGN KEY ("reversesActionId") REFERENCES "ModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModerationAction" ADD CONSTRAINT "moderation_action_subject_pair" CHECK (("subjectType" IS NULL) = ("subjectId" IS NULL));
ALTER TABLE "ModerationAction" ADD CONSTRAINT "moderation_action_expiry_after_create" CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt");
ALTER TABLE "ModerationAction" ADD CONSTRAINT "moderation_action_claim_complete" CHECK (
  ("expiryClaimId" IS NULL AND "expiryClaimHolderId" IS NULL AND "expiryClaimFencingToken" IS NULL AND "expiryClaimedAt" IS NULL AND "expiryClaimExpiresAt" IS NULL)
  OR
  ("expiryClaimId" IS NOT NULL AND "expiryClaimHolderId" IS NOT NULL AND "expiryClaimFencingToken" > 0 AND "expiryClaimedAt" IS NOT NULL AND "expiryClaimExpiresAt" > "expiryClaimedAt")
);

CREATE TABLE "ModerationCheck" (
  "id" TEXT NOT NULL,
  "actorId" TEXT,
  "surface" TEXT NOT NULL,
  "subjectType" "ModerationSubjectType",
  "subjectId" TEXT,
  "contentHash" TEXT NOT NULL,
  "decision" "ModerationDecision" NOT NULL,
  "labels" TEXT[] NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT,
  "providerRequestId" TEXT,
  "durationMs" INTEGER NOT NULL,
  "attempts" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ModerationCheck_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_check_subject_pair" CHECK (("subjectType" IS NULL) = ("subjectId" IS NULL)),
  CONSTRAINT "moderation_check_confidence" CHECK ("confidence" >= 0 AND "confidence" <= 1),
  CONSTRAINT "moderation_check_duration" CHECK ("durationMs" >= 0 AND "durationMs" <= 5000),
  CONSTRAINT "moderation_check_attempts" CHECK ("attempts" >= 1 AND "attempts" <= 2),
  CONSTRAINT "moderation_check_hash" CHECK ("contentHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "moderation_check_bounds" CHECK (char_length("surface") BETWEEN 1 AND 64 AND char_length("provider") BETWEEN 1 AND 64 AND cardinality("labels") <= 16)
);

CREATE TABLE "ModerationReview" (
  "id" TEXT NOT NULL,
  "checkId" TEXT,
  "reportId" TEXT,
  "subjectType" "ModerationSubjectType" NOT NULL,
  "subjectId" TEXT NOT NULL,
  "status" "ModerationReviewStatus" NOT NULL DEFAULT 'OPEN',
  "assignedToId" TEXT,
  "claimedAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "resolutionActionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ModerationReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_review_claim_shape" CHECK (("assignedToId" IS NULL) = ("claimedAt" IS NULL)),
  CONSTRAINT "moderation_review_resolution_shape" CHECK (("status" IN ('RESOLVED', 'DISMISSED')) = ("resolvedAt" IS NOT NULL))
);

CREATE TABLE "ModerationEvidence" (
  "id" TEXT NOT NULL,
  "reviewId" TEXT,
  "reportId" TEXT,
  "purpose" "ModerationEvidencePurpose" NOT NULL,
  "subjectType" "ModerationSubjectType" NOT NULL,
  "subjectId" TEXT NOT NULL,
  "cryptoVersion" INTEGER NOT NULL,
  "encryptionKeyId" TEXT NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "nonce" BYTEA NOT NULL,
  "authTag" BYTEA NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ModerationEvidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_evidence_parent" CHECK ("reviewId" IS NOT NULL OR "reportId" IS NOT NULL),
  CONSTRAINT "moderation_evidence_expiry" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "moderation_evidence_crypto" CHECK ("cryptoVersion" > 0 AND octet_length("nonce") = 12 AND octet_length("authTag") = 16 AND octet_length("ciphertext") BETWEEN 1 AND 65536)
);

CREATE TABLE "ContentRestriction" (
  "id" TEXT NOT NULL,
  "subjectType" "ModerationSubjectType" NOT NULL,
  "subjectId" TEXT NOT NULL,
  "removalActionId" TEXT NOT NULL,
  "reversalActionId" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt" TIMESTAMP(3),
  CONSTRAINT "ContentRestriction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_restriction_reversal_shape" CHECK (("active" AND "reversalActionId" IS NULL AND "reversedAt" IS NULL) OR (NOT "active" AND "reversalActionId" IS NOT NULL AND "reversedAt" IS NOT NULL))
);

CREATE TABLE "ModerationAppeal" (
  "id" TEXT NOT NULL,
  "actionId" TEXT NOT NULL,
  "appellantId" TEXT,
  "status" "ModerationAppealStatus" NOT NULL DEFAULT 'OPEN',
  "memberReason" TEXT NOT NULL,
  "safeReceipt" TEXT NOT NULL,
  "resolvedById" TEXT,
  "resolutionReason" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ModerationAppeal_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_appeal_resolution_shape" CHECK (("status" = 'OPEN' AND "resolvedAt" IS NULL AND "resolvedById" IS NULL) OR ("status" <> 'OPEN' AND "resolvedAt" IS NOT NULL))
);

CREATE TABLE "ModerationAppealToken" (
  "id" TEXT NOT NULL,
  "actionId" TEXT NOT NULL,
  "userId" TEXT,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "appealId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ModerationAppealToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "moderation_appeal_token_expiry" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "moderation_appeal_token_consumption" CHECK (("consumedAt" IS NULL) = ("appealId" IS NULL))
);

CREATE TABLE "AdminElevation" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "roleAtIssue" "UserRole" NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "scopes" "AdminElevationScope"[] NOT NULL,
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminElevation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "admin_elevation_expiry" CHECK ("expiresAt" > "issuedAt" AND "expiresAt" <= "issuedAt" + INTERVAL '10 minutes'),
  CONSTRAINT "admin_elevation_scopes" CHECK (cardinality("scopes") BETWEEN 1 AND 5)
);

CREATE UNIQUE INDEX "ModerationReview_checkId_key" ON "ModerationReview"("checkId");
CREATE INDEX "ModerationReview_status_createdAt_id_idx" ON "ModerationReview"("status", "createdAt", "id");
CREATE INDEX "ModerationReview_assignedToId_status_createdAt_idx" ON "ModerationReview"("assignedToId", "status", "createdAt");
CREATE INDEX "ModerationReview_subjectType_subjectId_createdAt_idx" ON "ModerationReview"("subjectType", "subjectId", "createdAt");
CREATE UNIQUE INDEX "moderation_open_review_once" ON "ModerationReview"("subjectType", "subjectId") WHERE "status" IN ('OPEN', 'CLAIMED');
CREATE INDEX "ModerationCheck_decision_createdAt_idx" ON "ModerationCheck"("decision", "createdAt");
CREATE INDEX "ModerationCheck_subjectType_subjectId_createdAt_idx" ON "ModerationCheck"("subjectType", "subjectId", "createdAt");
CREATE INDEX "ModerationCheck_actorId_createdAt_idx" ON "ModerationCheck"("actorId", "createdAt");
CREATE INDEX "ModerationEvidence_reviewId_expiresAt_idx" ON "ModerationEvidence"("reviewId", "expiresAt");
CREATE INDEX "ModerationEvidence_reportId_expiresAt_idx" ON "ModerationEvidence"("reportId", "expiresAt");
CREATE INDEX "ModerationEvidence_subjectType_subjectId_createdAt_idx" ON "ModerationEvidence"("subjectType", "subjectId", "createdAt");
CREATE INDEX "ModerationEvidence_expiresAt_idx" ON "ModerationEvidence"("expiresAt");
CREATE UNIQUE INDEX "ContentRestriction_removalActionId_key" ON "ContentRestriction"("removalActionId");
CREATE UNIQUE INDEX "ContentRestriction_reversalActionId_key" ON "ContentRestriction"("reversalActionId");
CREATE INDEX "ContentRestriction_subjectType_subjectId_active_idx" ON "ContentRestriction"("subjectType", "subjectId", "active");
CREATE UNIQUE INDEX "moderation_active_restriction_once" ON "ContentRestriction"("subjectType", "subjectId") WHERE "active";
CREATE UNIQUE INDEX "ModerationAppeal_safeReceipt_key" ON "ModerationAppeal"("safeReceipt");
CREATE INDEX "ModerationAppeal_status_createdAt_id_idx" ON "ModerationAppeal"("status", "createdAt", "id");
CREATE INDEX "ModerationAppeal_appellantId_status_createdAt_idx" ON "ModerationAppeal"("appellantId", "status", "createdAt");
CREATE INDEX "ModerationAppeal_actionId_status_idx" ON "ModerationAppeal"("actionId", "status");
CREATE UNIQUE INDEX "moderation_open_appeal_once" ON "ModerationAppeal"("actionId", "appellantId") WHERE "status" = 'OPEN';
CREATE UNIQUE INDEX "ModerationAppealToken_tokenHash_key" ON "ModerationAppealToken"("tokenHash");
CREATE INDEX "ModerationAppealToken_actionId_expiresAt_idx" ON "ModerationAppealToken"("actionId", "expiresAt");
CREATE INDEX "ModerationAppealToken_userId_expiresAt_idx" ON "ModerationAppealToken"("userId", "expiresAt");
CREATE INDEX "ModerationAppealToken_expiresAt_consumedAt_idx" ON "ModerationAppealToken"("expiresAt", "consumedAt");
CREATE UNIQUE INDEX "AdminElevation_tokenHash_key" ON "AdminElevation"("tokenHash");
CREATE INDEX "AdminElevation_sessionId_expiresAt_idx" ON "AdminElevation"("sessionId", "expiresAt");
CREATE INDEX "AdminElevation_userId_expiresAt_idx" ON "AdminElevation"("userId", "expiresAt");
CREATE INDEX "AdminElevation_expiresAt_revokedAt_idx" ON "AdminElevation"("expiresAt", "revokedAt");

ALTER TABLE "ModerationCheck" ADD CONSTRAINT "ModerationCheck_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationReview" ADD CONSTRAINT "ModerationReview_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "ModerationCheck"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationReview" ADD CONSTRAINT "ModerationReview_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationReview" ADD CONSTRAINT "ModerationReview_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationReview" ADD CONSTRAINT "ModerationReview_resolutionActionId_fkey" FOREIGN KEY ("resolutionActionId") REFERENCES "ModerationAction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationEvidence" ADD CONSTRAINT "ModerationEvidence_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ModerationReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationEvidence" ADD CONSTRAINT "ModerationEvidence_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ContentRestriction" ADD CONSTRAINT "ContentRestriction_removalActionId_fkey" FOREIGN KEY ("removalActionId") REFERENCES "ModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContentRestriction" ADD CONSTRAINT "ContentRestriction_reversalActionId_fkey" FOREIGN KEY ("reversalActionId") REFERENCES "ModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModerationAppeal" ADD CONSTRAINT "ModerationAppeal_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "ModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModerationAppeal" ADD CONSTRAINT "ModerationAppeal_appellantId_fkey" FOREIGN KEY ("appellantId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationAppeal" ADD CONSTRAINT "ModerationAppeal_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationAppealToken" ADD CONSTRAINT "ModerationAppealToken_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "ModerationAction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModerationAppealToken" ADD CONSTRAINT "ModerationAppealToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ModerationAppealToken" ADD CONSTRAINT "ModerationAppealToken_appealId_fkey" FOREIGN KEY ("appealId") REFERENCES "ModerationAppeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AdminElevation" ADD CONSTRAINT "AdminElevation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdminElevation" ADD CONSTRAINT "AdminElevation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
