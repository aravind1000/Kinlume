import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";
import { initializeTelemetry, shutdownTelemetry } from "../src/lib/observability";
import {
  parsePrivateMediaReconciliationArguments,
  runPrivateMediaReconciliation,
} from "../src/server/services/private-media-reconciliation";

async function run(): Promise<void> {
  const options = parsePrivateMediaReconciliationArguments(process.argv.slice(2));
  const summary = await runPrivateMediaReconciliation(options);
  console.log(JSON.stringify({ task: "private-media.reconciliation", ...summary }));
  if (summary.failed > 0) process.exitCode = 1;
}

initializeTelemetry();
void run().catch((error: unknown) => {
  console.error(
    "Private media reconciliation could not run:",
    error instanceof Error && error.message.startsWith("Usage:")
      ? error.message
      : "Check database and private storage configuration, then retry.",
  );
  process.exitCode = 1;
}).finally(async () => {
  try {
    await prisma.$disconnect();
  } finally {
    try {
      await shutdownTelemetry();
    } catch {
      process.exitCode = 1;
    }
  }
});
