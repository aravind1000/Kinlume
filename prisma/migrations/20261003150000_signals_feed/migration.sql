ALTER TYPE "ReportTargetType" ADD VALUE 'POST_COMMENT';
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';
CREATE TYPE "SignalKind" AS ENUM ('UPDATE', 'BUILDING', 'QUESTION', 'OFFER', 'LOOKING_FOR', 'MILESTONE');
ALTER TABLE "Post"
  ADD COLUMN "kind" "SignalKind" NOT NULL DEFAULT 'UPDATE',
  ADD COLUMN "topics" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "linkUrl" TEXT,
  ADD COLUMN "isResolved" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "commentsLocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "editedAt" TIMESTAMP(3),
  ADD COLUMN "repostOfId" TEXT;
UPDATE "Post" SET "kind" = CASE WHEN "type" = 'QUESTION' THEN 'QUESTION'::"SignalKind" WHEN "type" = 'ACHIEVEMENT' THEN 'MILESTONE'::"SignalKind" ELSE 'UPDATE'::"SignalKind" END;
ALTER TABLE "PostComment" ADD COLUMN "parentId" TEXT, ADD COLUMN "editedAt" TIMESTAMP(3);
CREATE TABLE "PostReaction" ("postId" TEXT NOT NULL, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "PostReaction_pkey" PRIMARY KEY ("postId", "userId"));
CREATE TABLE "PostSave" ("postId" TEXT NOT NULL, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "PostSave_pkey" PRIMARY KEY ("postId", "userId"));
CREATE TABLE "PostCommentReaction" ("commentId" TEXT NOT NULL, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "PostCommentReaction_pkey" PRIMARY KEY ("commentId", "userId"));
CREATE UNIQUE INDEX "Post_authorId_repostOfId_key" ON "Post"("authorId", "repostOfId");
CREATE INDEX "Post_repostOfId_createdAt_idx" ON "Post"("repostOfId", "createdAt");
CREATE INDEX "Post_visibility_createdAt_id_idx" ON "Post"("visibility", "createdAt", "id");
CREATE INDEX "Post_kind_isResolved_createdAt_id_idx" ON "Post"("kind", "isResolved", "createdAt", "id");
CREATE INDEX "Post_topics_idx" ON "Post" USING GIN ("topics");
CREATE INDEX "PostComment_postId_parentId_createdAt_id_idx" ON "PostComment"("postId", "parentId", "createdAt", "id");
CREATE INDEX "PostComment_parentId_idx" ON "PostComment"("parentId");
CREATE INDEX "PostComment_authorId_createdAt_idx" ON "PostComment"("authorId", "createdAt");
CREATE INDEX "PostReaction_userId_createdAt_idx" ON "PostReaction"("userId", "createdAt");
CREATE INDEX "PostSave_userId_createdAt_idx" ON "PostSave"("userId", "createdAt");
CREATE INDEX "PostCommentReaction_userId_createdAt_idx" ON "PostCommentReaction"("userId", "createdAt");
ALTER TABLE "Post" ADD CONSTRAINT "Post_repostOfId_fkey" FOREIGN KEY ("repostOfId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PostComment" ADD CONSTRAINT "PostComment_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "PostComment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PostReaction" ADD CONSTRAINT "PostReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE, ADD CONSTRAINT "PostReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PostSave" ADD CONSTRAINT "PostSave_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE, ADD CONSTRAINT "PostSave_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PostCommentReaction" ADD CONSTRAINT "PostCommentReaction_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "PostComment"("id") ON DELETE CASCADE ON UPDATE CASCADE, ADD CONSTRAINT "PostCommentReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Post" ADD CONSTRAINT "Post_topics_limit_check" CHECK (cardinality("topics") <= 5), ADD CONSTRAINT "Post_repost_not_self_check" CHECK ("repostOfId" IS NULL OR "repostOfId" <> "id");
ALTER TABLE "PostComment" ADD CONSTRAINT "PostComment_parent_not_self_check" CHECK ("parentId" IS NULL OR "parentId" <> "id");
COMMIT;
