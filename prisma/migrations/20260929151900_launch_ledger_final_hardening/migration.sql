BEGIN;

-- Attribution evidence is append-only. PostgreSQL implements ON DELETE SET
-- NULL through a nested referential-integrity trigger. Requiring that nested
-- trigger context as well as the absence of the parent prevents an ordinary
-- writer from erasing attribution while retaining deletion-time privacy.
CREATE OR REPLACE FUNCTION "nexion_allow_user_anonymization_only"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND OLD."userId" IS NOT NULL
       AND NEW."userId" IS NULL
       AND pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - 'userId') = (to_jsonb(OLD) - 'userId')
       AND NOT EXISTS (
           SELECT 1
           FROM "User"
           WHERE "id" = OLD."userId"
       ) THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

-- Keep the composite relationship repair self-contained for databases that
-- briefly ran a release candidate without the earlier hardening migration.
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

CREATE OR REPLACE FUNCTION "nexion_protect_used_launch_invitation_cohort"()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."cohortId" IS DISTINCT FROM NEW."cohortId"
       AND (
           OLD."usedCount" > 0
           OR EXISTS (
               SELECT 1
               FROM "LaunchInvitationRedemption"
               WHERE "invitationId" = OLD."id"
           )
       ) THEN
        RAISE EXCEPTION 'used launch invitation cohort is immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "LaunchInvitation_used_cohort_immutable" ON "LaunchInvitation";
CREATE TRIGGER "LaunchInvitation_used_cohort_immutable"
BEFORE UPDATE OF "cohortId" ON "LaunchInvitation"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_used_launch_invitation_cohort"();

COMMIT;
