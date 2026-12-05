BEGIN;

-- Legacy accounts deliberately remain NULL until the member explicitly confirms
-- adult eligibility and accepts the exact current legal-document versions.
ALTER TABLE "User"
ADD COLUMN "adultEligibilityConfirmedAt" TIMESTAMP(3);

CREATE TYPE "LegalDocumentKind" AS ENUM ('TERMS', 'PRIVACY');

CREATE TABLE "LegalDocumentVersion" (
    "id" TEXT NOT NULL,
    "kind" "LegalDocumentKind" NOT NULL,
    "version" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalDocumentVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LegalDocumentVersion_version_nonempty_check"
        CHECK (char_length(btrim("version")) BETWEEN 1 AND 100),
    CONSTRAINT "LegalDocumentVersion_contentHash_format_check"
        CHECK (char_length("contentHash") = 64 AND "contentHash" ~ '^[0-9a-f]{64}$')
);

-- Release legal metadata is part of the migration, not demo seed state. The
-- application verifies these immutable hashes against the checked-in catalog.
INSERT INTO "LegalDocumentVersion" (
    "id", "kind", "version", "contentHash", "effectiveAt", "createdAt"
)
VALUES
    (
        'legal-terms-2026-09-29',
        'TERMS',
        '2026-09-29',
        '12fb93a25302c7b56cff69ec0cf9f71d9d399e0a8d34f8fe23bffe48a215c552',
        TIMESTAMP '2026-09-29 00:00:00',
        TIMESTAMP '2026-09-29 00:00:00'
    ),
    (
        'legal-privacy-2026-09-29',
        'PRIVACY',
        '2026-09-29',
        '02fb911cb8699f6e5b52cc4f82df9e4745432f0174a8c432120a18c2723a3317',
        TIMESTAMP '2026-09-29 00:00:00',
        TIMESTAMP '2026-09-29 00:00:00'
    );

CREATE TABLE "LegalAcceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "documentVersionId" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipHash" TEXT,
    "userAgentHash" TEXT,
    "evidenceFormatVersion" INTEGER NOT NULL,
    "evidenceKeyVersion" INTEGER NOT NULL,

    CONSTRAINT "LegalAcceptance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LegalAcceptance_ipHash_format_check"
        CHECK ("ipHash" IS NULL OR (char_length("ipHash") = 64 AND "ipHash" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "LegalAcceptance_userAgentHash_format_check"
        CHECK ("userAgentHash" IS NULL OR (char_length("userAgentHash") = 64 AND "userAgentHash" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "LegalAcceptance_evidenceFormatVersion_positive_check"
        CHECK ("evidenceFormatVersion" > 0),
    CONSTRAINT "LegalAcceptance_evidenceKeyVersion_positive_check"
        CHECK ("evidenceKeyVersion" > 0)
);

CREATE TABLE "LaunchCohort" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LaunchCohort_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LaunchCohort_name_nonempty_check"
        CHECK (char_length(btrim("name")) BETWEEN 1 AND 200),
    CONSTRAINT "LaunchCohort_capacity_positive_check"
        CHECK ("capacity" > 0),
    CONSTRAINT "LaunchCohort_usedCount_bounds_check"
        CHECK ("usedCount" >= 0 AND "usedCount" <= "capacity"),
    CONSTRAINT "LaunchCohort_window_check"
        CHECK ("endsAt" IS NULL OR "startsAt" < "endsAt"),
    CONSTRAINT "LaunchCohort_closedAt_check"
        CHECK ("closedAt" IS NULL OR "closedAt" >= "createdAt")
);

CREATE TABLE "LaunchInvitation" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "emailHash" TEXT,
    "emailHashKeyVersion" INTEGER,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LaunchInvitation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LaunchInvitation_codeHash_format_check"
        CHECK (char_length("codeHash") = 64 AND "codeHash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "LaunchInvitation_emailHash_format_check"
        CHECK ("emailHash" IS NULL OR (char_length("emailHash") = 64 AND "emailHash" ~ '^[0-9a-f]{64}$')),
    CONSTRAINT "LaunchInvitation_emailHash_key_check"
        CHECK (
            ("emailHash" IS NULL AND "emailHashKeyVersion" IS NULL)
            OR (
                "emailHash" IS NOT NULL
                AND "emailHashKeyVersion" IS NOT NULL
                AND "emailHashKeyVersion" > 0
            )
        ),
    CONSTRAINT "LaunchInvitation_maxUses_positive_check"
        CHECK ("maxUses" > 0),
    CONSTRAINT "LaunchInvitation_usedCount_bounds_check"
        CHECK ("usedCount" >= 0 AND "usedCount" <= "maxUses"),
    CONSTRAINT "LaunchInvitation_expiresAt_check"
        CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt"),
    CONSTRAINT "LaunchInvitation_revokedAt_check"
        CHECK ("revokedAt" IS NULL OR "revokedAt" >= "createdAt")
);

CREATE TABLE "LaunchInvitationRedemption" (
    "id" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "userId" TEXT,
    "consumedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LaunchInvitationRedemption_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LegalDocumentVersion_kind_version_key"
ON "LegalDocumentVersion"("kind", "version");

CREATE INDEX "LegalDocumentVersion_kind_effectiveAt_idx"
ON "LegalDocumentVersion"("kind", "effectiveAt");

CREATE UNIQUE INDEX "LegalAcceptance_userId_documentVersionId_key"
ON "LegalAcceptance"("userId", "documentVersionId");

CREATE INDEX "LegalAcceptance_userId_acceptedAt_idx"
ON "LegalAcceptance"("userId", "acceptedAt");

CREATE INDEX "LegalAcceptance_documentVersionId_acceptedAt_idx"
ON "LegalAcceptance"("documentVersionId", "acceptedAt");

CREATE INDEX "LaunchCohort_availability_idx"
ON "LaunchCohort"("closedAt", "startsAt", "endsAt", "usedCount", "capacity");

CREATE INDEX "LaunchCohort_createdAt_idx"
ON "LaunchCohort"("createdAt");

CREATE UNIQUE INDEX "LaunchInvitation_codeHash_key"
ON "LaunchInvitation"("codeHash");

CREATE INDEX "LaunchInvitation_availability_idx"
ON "LaunchInvitation"("cohortId", "revokedAt", "expiresAt", "usedCount", "maxUses");

CREATE INDEX "LaunchInvitation_emailHash_idx"
ON "LaunchInvitation"("emailHash");

CREATE INDEX "LaunchInvitation_createdAt_idx"
ON "LaunchInvitation"("createdAt");

-- PostgreSQL UNIQUE permits multiple NULL values, retaining an anonymized ledger
-- while guaranteeing that one live user cannot be attributed twice.
CREATE UNIQUE INDEX "LaunchInvitationRedemption_userId_key"
ON "LaunchInvitationRedemption"("userId");

CREATE INDEX "LaunchInvitationRedemption_invitationId_consumedAt_idx"
ON "LaunchInvitationRedemption"("invitationId", "consumedAt");

CREATE INDEX "LaunchInvitationRedemption_cohortId_consumedAt_idx"
ON "LaunchInvitationRedemption"("cohortId", "consumedAt");

ALTER TABLE "LegalAcceptance"
ADD CONSTRAINT "LegalAcceptance_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "LegalAcceptance"
ADD CONSTRAINT "LegalAcceptance_documentVersionId_fkey"
FOREIGN KEY ("documentVersionId") REFERENCES "LegalDocumentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LaunchInvitation"
ADD CONSTRAINT "LaunchInvitation_cohortId_fkey"
FOREIGN KEY ("cohortId") REFERENCES "LaunchCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LaunchInvitationRedemption"
ADD CONSTRAINT "LaunchInvitationRedemption_invitationId_fkey"
FOREIGN KEY ("invitationId") REFERENCES "LaunchInvitation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LaunchInvitationRedemption"
ADD CONSTRAINT "LaunchInvitationRedemption_cohortId_fkey"
FOREIGN KEY ("cohortId") REFERENCES "LaunchCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "LaunchInvitationRedemption"
ADD CONSTRAINT "LaunchInvitationRedemption_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "nexion_reject_immutable_change"()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

-- Account deletion may anonymize user attribution through the declared SET NULL
-- foreign key. Every other update or delete remains forbidden.
CREATE FUNCTION "nexion_allow_user_anonymization_only"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."userId" IS NOT NULL
           AND NEW."userId" IS NULL
           AND (to_jsonb(NEW) - 'userId') = (to_jsonb(OLD) - 'userId') THEN
            RETURN NEW;
        END IF;
    END IF;

    RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "nexion_require_initial_user_attribution"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."userId" IS NULL THEN
        RAISE EXCEPTION '% requires user attribution when created', TG_TABLE_NAME
            USING ERRCODE = '23502';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "nexion_prevent_invitation_reopen"()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS NULL THEN
        RAISE EXCEPTION 'revoked launch invitations cannot be reopened'
            USING ERRCODE = '55000';
    END IF;

    IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN
        RAISE EXCEPTION 'launch invitation revocation evidence is immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "nexion_verify_redemption_cohort"()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM 1
    FROM "LaunchInvitation"
    WHERE "id" = NEW."invitationId"
      AND "cohortId" = NEW."cohortId";

    IF NOT FOUND THEN
        RAISE EXCEPTION 'launch invitation redemption cohort mismatch'
            USING ERRCODE = '23503';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "LegalDocumentVersion_immutable"
BEFORE UPDATE OR DELETE ON "LegalDocumentVersion"
FOR EACH ROW EXECUTE FUNCTION "nexion_reject_immutable_change"();

CREATE TRIGGER "LegalAcceptance_immutable"
BEFORE UPDATE OR DELETE ON "LegalAcceptance"
FOR EACH ROW EXECUTE FUNCTION "nexion_allow_user_anonymization_only"();

CREATE TRIGGER "LegalAcceptance_require_user"
BEFORE INSERT ON "LegalAcceptance"
FOR EACH ROW EXECUTE FUNCTION "nexion_require_initial_user_attribution"();

CREATE TRIGGER "LaunchInvitationRedemption_immutable"
BEFORE UPDATE OR DELETE ON "LaunchInvitationRedemption"
FOR EACH ROW EXECUTE FUNCTION "nexion_allow_user_anonymization_only"();

CREATE TRIGGER "LaunchInvitationRedemption_require_user"
BEFORE INSERT ON "LaunchInvitationRedemption"
FOR EACH ROW EXECUTE FUNCTION "nexion_require_initial_user_attribution"();

CREATE TRIGGER "LaunchInvitationRedemption_cohort_match"
BEFORE INSERT OR UPDATE ON "LaunchInvitationRedemption"
FOR EACH ROW EXECUTE FUNCTION "nexion_verify_redemption_cohort"();

CREATE TRIGGER "LaunchInvitation_no_reopen"
BEFORE UPDATE ON "LaunchInvitation"
FOR EACH ROW EXECUTE FUNCTION "nexion_prevent_invitation_reopen"();

COMMIT;
