import { createHash } from "node:crypto";
import { isAnonymousMutationSupervisorOwned, isSafeAnonymousMutationDatabaseUrl } from "./anonymous";
import { DEMO_ACCOUNTS } from "./nexus";

export async function resetFounderPresenceHeartbeatBucket(): Promise<void> {
  const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
  let safeApplication = false;
  try {
    const application = new URL(process.env.NEXUS_E2E_APP_URL ?? "");
    safeApplication = application.protocol === "http:"
      && ["127.0.0.1", "localhost", "[::1]"].includes(application.hostname)
      && application.pathname === "/"
      && !application.username && !application.password && !application.search && !application.hash;
  } catch { /* The owned browser origin is mandatory. */ }
  if (!isAnonymousMutationSupervisorOwned(process.env.NEXUS_E2E_EXTERNAL_SERVER)
    || !databaseUrl || !isSafeAnonymousMutationDatabaseUrl(databaseUrl)
    || process.env.DATABASE_URL !== databaseUrl || !safeApplication) {
    throw new Error("Presence fixture reset requires the owned loopback browser and exact disposable nexus_test database.");
  }

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const founder = await prisma.user.findUnique({ where: { email: DEMO_ACCOUNTS.founder.email }, select: { id: true } });
    if (!founder) throw new Error("The guarded browser fixture is missing its seeded founder.");
    const key = createHash("sha256").update(`presence-heartbeat:${founder.id}`).digest("hex");
    await prisma.rateLimitBucket.deleteMany({ where: { key } });
  } finally {
    await prisma.$disconnect();
  }
}
