import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { prisma } from "../src/lib/db/prisma";
import { initializeTelemetry, shutdownTelemetry } from "../src/lib/observability";
import { parseStorageCleanupWorkerOptions, runStorageCleanupWorker } from "../src/server/workers/storage-cleanup-worker";

async function run(): Promise<void> {
  const options = parseStorageCleanupWorkerOptions(process.argv.slice(2));
  const controller = new AbortController();
  let signal: "SIGINT" | "SIGTERM" | undefined;
  const onSigint = () => { signal ??= "SIGINT"; controller.abort(); };
  const onSigterm = () => { signal ??= "SIGTERM"; controller.abort(); };
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  const summary = await runStorageCleanupWorker({ ...options, signal: controller.signal }).finally(() => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  });
  const healthy = !signal && (summary.state === "SUCCEEDED" || summary.state === "OVERLAP")
    && summary.retried === 0 && summary.deadLettered === 0 && !summary.continuationRequired;
  process.stdout.write(`${JSON.stringify({
    task: "storage.object.cleanup",
    healthy,
    ...(signal ? { signal } : {}),
    summary: {
      ...summary,
      ...(summary.fencingToken === undefined ? {} : { fencingToken: summary.fencingToken.toString(10) }),
      errors: Object.fromEntries(summary.errors),
    },
  })}\n`);
  if (signal) process.exitCode = signal === "SIGINT" ? 130 : 143;
  else if (!healthy) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
  initializeTelemetry();
  void run().catch(() => {
    process.stderr.write("Storage cleanup could not run. Check database and private storage configuration, then retry.\n");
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
