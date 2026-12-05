BEGIN;

CREATE TABLE "EngagementStreamState" (
    "recipientId" TEXT NOT NULL,
    "deletedThroughSequence" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngagementStreamState_pkey" PRIMARY KEY ("recipientId"),
    CONSTRAINT "EngagementStreamState_deletedThroughSequence_nonnegative_check"
        CHECK ("deletedThroughSequence" >= 0)
);

CREATE TABLE "StreamLease" (
    "connectionId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "ipKey" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "heartbeatAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StreamLease_pkey" PRIMARY KEY ("connectionId"),
    CONSTRAINT "StreamLease_ipKey_format_check"
        CHECK (char_length("ipKey") = 64 AND "ipKey" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "StreamLease_scope_nonempty_check"
        CHECK (char_length(btrim("scope")) BETWEEN 1 AND 100),
    CONSTRAINT "StreamLease_expiry_check"
        CHECK ("expiresAt" > "heartbeatAt")
);

CREATE TABLE "PresenceState" (
    "userId" TEXT NOT NULL,
    "heartbeatAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PresenceState_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "PresenceState_expiry_check"
        CHECK ("expiresAt" > "heartbeatAt")
);

CREATE TABLE "EphemeralSignal" (
    "sequence" BIGSERIAL NOT NULL,
    "conversationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "clientInstanceKey" TEXT NOT NULL,
    "typing" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EphemeralSignal_pkey" PRIMARY KEY ("sequence"),
    CONSTRAINT "EphemeralSignal_clientInstanceKey_nonempty_check"
        CHECK (char_length(btrim("clientInstanceKey")) BETWEEN 1 AND 128),
    CONSTRAINT "EphemeralSignal_expiry_check"
        CHECK ("expiresAt" > "createdAt")
);

CREATE INDEX "StreamLease_userId_expiresAt_idx"
ON "StreamLease"("userId", "expiresAt");

CREATE INDEX "StreamLease_ipKey_expiresAt_idx"
ON "StreamLease"("ipKey", "expiresAt");

CREATE INDEX "StreamLease_expiresAt_idx"
ON "StreamLease"("expiresAt");

CREATE INDEX "PresenceState_expiresAt_idx"
ON "PresenceState"("expiresAt");

CREATE INDEX "EphemeralSignal_conversationId_sequence_idx"
ON "EphemeralSignal"("conversationId", "sequence");

CREATE INDEX "EphemeralSignal_actorId_expiresAt_idx"
ON "EphemeralSignal"("actorId", "expiresAt");

CREATE INDEX "EphemeralSignal_expiresAt_sequence_idx"
ON "EphemeralSignal"("expiresAt", "sequence");

ALTER TABLE "EngagementStreamState"
ADD CONSTRAINT "EngagementStreamState_recipientId_fkey"
FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "StreamLease"
ADD CONSTRAINT "StreamLease_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "StreamLease"
ADD CONSTRAINT "StreamLease_sessionId_fkey"
FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PresenceState"
ADD CONSTRAINT "PresenceState_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EphemeralSignal"
ADD CONSTRAINT "EphemeralSignal_conversationId_fkey"
FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EphemeralSignal"
ADD CONSTRAINT "EphemeralSignal_actorId_fkey"
FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION "nexion_track_engagement_event_deletion"()
RETURNS TRIGGER AS $$
BEGIN
    -- Cascading account deletion removes the state row too. Retention cleanup
    -- while the recipient still exists advances the durable stale boundary.
    IF EXISTS (SELECT 1 FROM "User" WHERE "id" = OLD."recipientId") THEN
        INSERT INTO "EngagementStreamState" (
            "recipientId", "deletedThroughSequence", "updatedAt"
        ) VALUES (
            OLD."recipientId", OLD."sequence", (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        )
        ON CONFLICT ("recipientId") DO UPDATE SET
            "deletedThroughSequence" = GREATEST(
                "EngagementStreamState"."deletedThroughSequence",
                EXCLUDED."deletedThroughSequence"
            ),
            "updatedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EngagementEvent_track_deletion"
BEFORE DELETE ON "EngagementEvent"
FOR EACH ROW EXECUTE FUNCTION "nexion_track_engagement_event_deletion"();

CREATE FUNCTION "nexion_stream_watermark_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."deletedThroughSequence" < OLD."deletedThroughSequence" THEN
        RAISE EXCEPTION 'Engagement stream deleted-through watermarks cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EngagementStreamState_watermark_monotonic"
BEFORE UPDATE ON "EngagementStreamState"
FOR EACH ROW EXECUTE FUNCTION "nexion_stream_watermark_monotonic"();

COMMIT;
