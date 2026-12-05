BEGIN;

-- This migration is intentionally safe on databases that were created from a
-- release candidate where these constraints were already present. Existing
-- deployments that applied the earlier launch migration receive the same
-- protections here without rewriting migration history.
DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conrelid = '"LaunchInvitation"'::regclass
          AND conname = 'LaunchInvitation_id_cohortId_key'
          AND contype = 'u'
    ) THEN
        ALTER TABLE "LaunchInvitation"
        ADD CONSTRAINT "LaunchInvitation_id_cohortId_key" UNIQUE ("id", "cohortId");
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conrelid = '"LaunchInvitationRedemption"'::regclass
          AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
          AND contype = 'f'
    ) THEN
        ALTER TABLE "LaunchInvitationRedemption"
        ADD CONSTRAINT "LaunchInvitationRedemption_invitation_cohort_fkey"
        FOREIGN KEY ("invitationId", "cohortId")
        REFERENCES "LaunchInvitation"("id", "cohortId")
        ON DELETE RESTRICT ON UPDATE RESTRICT;
    END IF;
END
$migration$;

-- PostgreSQL's ON DELETE SET NULL action remains the only permitted way to
-- anonymize these append-only evidence ledgers. A direct writer cannot erase
-- attribution while the referenced account still exists.
CREATE OR REPLACE FUNCTION "nexion_allow_user_anonymization_only"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."userId" IS NOT NULL
           AND NEW."userId" IS NULL
           AND (to_jsonb(NEW) - 'userId') = (to_jsonb(OLD) - 'userId')
           AND NOT EXISTS (
               SELECT 1
               FROM "User"
               WHERE "id" = OLD."userId"
           ) THEN
            RETURN NEW;
        END IF;
    END IF;

    RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

COMMIT;
