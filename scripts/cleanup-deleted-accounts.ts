import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { prisma } from "../src/lib/db/prisma";
import { initializeTelemetry, shutdownTelemetry } from "../src/lib/observability";
import {
  parseAccountDeletionWorkerOptions,
  runAccountDeletionCleanupWorker,
} from "../src/server/workers/account-deletion-worker";

async function run(): Promise<void> {
  const options = parseAccountDeletionWorkerOptions(process.argv.slice(2));
  const controller = new AbortController();
  let signal: "SIGINT" | "SIGTERM" | undefined;
  const onSigint = () => { signal ??= "SIGINT"; controller.abort(); };
  const onSigterm = () => { signal ??= "SIGTERM"; controller.abort(); };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  const summary = await runAccountDeletionCleanupWorker({ ...options, signal: controller.signal }).finally(() => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  });
  const output = {
    task: "account.deletion.cleanup",
    healthy: !signal && summary.state === "SUCCEEDED" && summary.retried === 0 && !summary.continuationRequired,
    ...(signal ? { signal } : {}),
    summary: {
      ...summary,
      ...(summary.fencingToken === undefined ? {} : { fencingToken: summary.fencingToken.toString(10) }),
      errors: Object.fromEntries(summary.errors),
    },
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
  if (signal) process.exitCode = signal === "SIGINT" ? 130 : 143;
  else if (summary.state !== "OVERLAP" && !output.healthy) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
  initializeTelemetry();
  void run().catch(() => {
    process.stderr.write("Account deletion cleanup could not run. Check database and storage configuration, then retry.\n");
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
}
