BEGIN;

LOCK TABLE "Referral" IN ACCESS EXCLUSIVE MODE;

-- Attribution and reward disagreements require an explicit operator decision.
-- Abort before any data mutation rather than inventing a financial winner.
DO $$
BEGIN
  IF EXISTS (
    SELECT "recipientId" FROM "Referral"
    WHERE "recipientId" IS NOT NULL
    GROUP BY "recipientId"
    HAVING COUNT(DISTINCT "inviterId") > 1 OR COUNT(DISTINCT "rewardType") > 1
  ) THEN
    RAISE EXCEPTION 'Ambiguous referral attribution or reward; reconcile duplicate recipients before retrying';
  END IF;
END $$;

CREATE TEMP TABLE referral_winners ON COMMIT DROP AS
WITH ranked AS (
  SELECT *, GREATEST(
    CASE "status" WHEN 'REWARDED' THEN 5 WHEN 'ACTIVE' THEN 4 WHEN 'ONBOARDED' THEN 3 WHEN 'REGISTERED' THEN 2 WHEN 'INVITED' THEN 1 ELSE 0 END,
    CASE WHEN "rewardedAt" IS NOT NULL THEN 5 WHEN "activatedAt" IS NOT NULL THEN 4 WHEN "onboardedAt" IS NOT NULL THEN 3 WHEN "registeredAt" IS NOT NULL THEN 2 ELSE 0 END
  ) AS milestone
  FROM "Referral" WHERE "recipientId" IS NOT NULL
)
SELECT "recipientId",
  (ARRAY_AGG("id" ORDER BY milestone DESC, "createdAt", "id"))[1] AS winner_id,
  MAX(milestone) AS milestone,
  MIN("registeredAt") AS "registeredAt", MIN("onboardedAt") AS "onboardedAt",
  MIN("activatedAt") AS "activatedAt", MIN("rewardedAt") AS "rewardedAt",
  MIN("rewardType"::text)::"ReferralRewardType" AS "rewardType"
FROM ranked GROUP BY "recipientId";

UPDATE "Referral" AS r SET
  "status" = (CASE w.milestone WHEN 5 THEN 'REWARDED' WHEN 4 THEN 'ACTIVE' WHEN 3 THEN 'ONBOARDED' WHEN 2 THEN 'REGISTERED' WHEN 1 THEN 'INVITED' ELSE 'CANCELLED' END)::"ReferralStatus",
  "registeredAt" = w."registeredAt", "onboardedAt" = w."onboardedAt",
  "activatedAt" = w."activatedAt", "rewardedAt" = w."rewardedAt",
  "rewardType" = w."rewardType", "updatedAt" = CURRENT_TIMESTAMP
FROM referral_winners AS w WHERE r."id" = w.winner_id;

UPDATE "Referral" AS r SET "status" = 'CANCELLED', "recipientId" = NULL, "updatedAt" = CURRENT_TIMESTAMP
FROM referral_winners AS w
WHERE r."recipientId" = w."recipientId" AND r."id" <> w.winner_id;

UPDATE "User" AS u SET "referredById" = r."inviterId"
FROM "Referral" AS r JOIN referral_winners AS w ON r."id" = w.winner_id
WHERE u."id" = w."recipientId" AND u."referredById" IS DISTINCT FROM r."inviterId";

WITH pending AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "inviterId", "invitedEmailHash" ORDER BY "createdAt", "id") AS position
  FROM "Referral" WHERE "status" = 'INVITED' AND "invitedEmailHash" IS NOT NULL
)
UPDATE "Referral" AS r SET "status" = 'CANCELLED', "updatedAt" = CURRENT_TIMESTAMP
FROM pending AS p WHERE r."id" = p."id" AND p.position > 1;

CREATE UNIQUE INDEX "Referral_recipientId_key" ON "Referral"("recipientId");
CREATE UNIQUE INDEX "Referral_inviterId_invitedEmailHash_pending_key"
  ON "Referral"("inviterId", "invitedEmailHash")
  WHERE "status" = 'INVITED' AND "invitedEmailHash" IS NOT NULL;

COMMIT;
