-- Install the production plan catalog without demo users or destructive seeding.
-- Existing plan records and their IDs/settings remain unchanged.
INSERT INTO "Plan" (
  "id", "code", "name", "dailyDiscoveryLimit", "monthlyAIQueryLimit",
  "monthlyAdvancedSearchLimit", "monthlyCompilerLimit", "monthlyOpportunityLimit", "updatedAt"
) VALUES
  ('nexus_plan_free', 'FREE', 'Free', 5, 20, 10, 2, 3, CURRENT_TIMESTAMP),
  ('nexus_plan_pro', 'PRO', 'Pro', 20, 200, 200, 20, 20, CURRENT_TIMESTAMP),
  ('nexus_plan_elite', 'ELITE', 'Elite', 50, 1000, -1, 100, 100, CURRENT_TIMESTAMP),
  ('nexus_plan_business', 'BUSINESS', 'Business', -1, -1, -1, -1, -1, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
