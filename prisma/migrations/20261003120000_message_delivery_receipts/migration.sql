ALTER TABLE "UserPreference" ADD COLUMN "readReceipts" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "MessageReceipt" (
  "messageId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3),
  CONSTRAINT "MessageReceipt_pkey" PRIMARY KEY ("messageId", "userId"),
  CONSTRAINT "MessageReceipt_read_after_delivery_check" CHECK ("readAt" IS NULL OR "readAt" >= "deliveredAt"),
  CONSTRAINT "MessageReceipt_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MessageReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MessageReceipt_userId_deliveredAt_idx" ON "MessageReceipt"("userId", "deliveredAt");
