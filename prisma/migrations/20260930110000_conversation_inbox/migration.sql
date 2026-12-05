BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TYPE "ConversationInboxFolder" AS ENUM ('FOCUSED', 'OTHER');

ALTER TABLE "ConversationParticipant"
  ADD COLUMN "starredAt" TIMESTAMP(3),
  ADD COLUMN "archivedAt" TIMESTAMP(3),
  ADD COLUMN "inboxFolder" "ConversationInboxFolder" NOT NULL DEFAULT 'FOCUSED',
  ADD COLUMN "markedUnreadAt" TIMESTAMP(3);

CREATE INDEX "ConversationParticipant_userId_archivedAt_inboxFolder_idx"
  ON "ConversationParticipant"("userId", "archivedAt", "inboxFolder");

COMMIT;
