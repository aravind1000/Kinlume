BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';
LOCK TABLE "LaunchInvitationRedemption", "ModerationAction", "StorageObject"
  IN SHARE ROW EXCLUSIVE MODE;

-- Remove a superseded single-column relation now protected by the immutable
-- invitation/cohort composite key. The composite constraint is deliberately
-- retained under its established name for rolling compatibility.
ALTER TABLE "LaunchInvitationRedemption"
  DROP CONSTRAINT IF EXISTS "LaunchInvitationRedemption_invitationId_fkey";

-- These narrower indexes were replaced by release query-shape indexes in the
-- moderation and private-media migrations.
DROP INDEX IF EXISTS "ModerationAction_targetUserId_createdAt_idx";
DROP INDEX IF EXISTS "StorageObject_ownerId_createdAt_idx";

-- Compatibility defaults intentionally remain for the controlled forward-only
-- cutover. The Prisma datamodel declares the same defaults so drift stays zero.

COMMIT;
