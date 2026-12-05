-- Additive discussion features; existing discussion and comment content is retained.
BEGIN;
ALTER TYPE "ReportTargetType" ADD VALUE 'CIRCLE_POST';
ALTER TYPE "ReportTargetType" ADD VALUE 'CIRCLE_COMMENT';

ALTER TABLE "CirclePost"
  ADD COLUMN "isPinned" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "isLocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "editedAt" TIMESTAMP(3);
ALTER TABLE "CircleComment"
  ADD COLUMN "parentId" TEXT,
  ADD COLUMN "editedAt" TIMESTAMP(3);
ALTER TABLE "CircleComment" ADD CONSTRAINT "CircleComment_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "CircleComment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CircleComment" ADD CONSTRAINT "CircleComment_parent_not_self_check" CHECK ("parentId" IS NULL OR "parentId" <> "id");

CREATE TABLE "CirclePostReaction" (
  "postId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CirclePostReaction_pkey" PRIMARY KEY ("postId", "userId"),
  CONSTRAINT "CirclePostReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CirclePost"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CirclePostReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "CircleCommentReaction" (
  "commentId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CircleCommentReaction_pkey" PRIMARY KEY ("commentId", "userId"),
  CONSTRAINT "CircleCommentReaction_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "CircleComment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CircleCommentReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "CirclePostSave" (
  "postId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CirclePostSave_pkey" PRIMARY KEY ("postId", "userId"),
  CONSTRAINT "CirclePostSave_postId_fkey" FOREIGN KEY ("postId") REFERENCES "CirclePost"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CirclePostSave_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CirclePost_circleId_isPinned_createdAt_id_idx" ON "CirclePost"("circleId", "isPinned", "createdAt", "id");
CREATE INDEX "CircleComment_postId_parentId_createdAt_id_idx" ON "CircleComment"("postId", "parentId", "createdAt", "id");
CREATE INDEX "CircleComment_parentId_idx" ON "CircleComment"("parentId");
CREATE INDEX "CirclePostReaction_userId_idx" ON "CirclePostReaction"("userId");
CREATE INDEX "CircleCommentReaction_userId_idx" ON "CircleCommentReaction"("userId");
CREATE INDEX "CirclePostSave_userId_createdAt_idx" ON "CirclePostSave"("userId", "createdAt");
COMMIT;
