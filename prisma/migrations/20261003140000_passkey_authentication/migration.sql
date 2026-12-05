CREATE TABLE "UserPasskey" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "credentialId" TEXT NOT NULL,
  "userHandle" TEXT NOT NULL,
  "publicKey" BYTEA NOT NULL,
  "counter" BIGINT NOT NULL DEFAULT 0,
  "transports" TEXT[] NOT NULL,
  "name" TEXT NOT NULL,
  "deviceType" TEXT NOT NULL,
  "backedUp" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  CONSTRAINT "UserPasskey_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "UserPasskey_counter_check" CHECK ("counter" >= 0 AND "counter" <= 4294967295),
  CONSTRAINT "UserPasskey_deviceType_check" CHECK ("deviceType" IN ('singleDevice', 'multiDevice')),
  CONSTRAINT "UserPasskey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "UserPasskey_credentialId_key" ON "UserPasskey"("credentialId");
CREATE INDEX "UserPasskey_userId_createdAt_idx" ON "UserPasskey"("userId", "createdAt");

CREATE TABLE "PasskeyChallenge" (
  "tokenHash" TEXT NOT NULL,
  "challenge" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "userId" TEXT,
  "sessionId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PasskeyChallenge_pkey" PRIMARY KEY ("tokenHash"),
  CONSTRAINT "PasskeyChallenge_scope_check" CHECK (
    ("purpose" = 'REGISTER' AND "userId" IS NOT NULL AND "sessionId" IS NOT NULL)
    OR ("purpose" = 'AUTHENTICATE' AND "userId" IS NULL AND "sessionId" IS NULL)
  ),
  CONSTRAINT "PasskeyChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PasskeyChallenge_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PasskeyChallenge_expiresAt_idx" ON "PasskeyChallenge"("expiresAt");
CREATE INDEX "PasskeyChallenge_userId_purpose_idx" ON "PasskeyChallenge"("userId", "purpose");
CREATE INDEX "PasskeyChallenge_sessionId_idx" ON "PasskeyChallenge"("sessionId");
