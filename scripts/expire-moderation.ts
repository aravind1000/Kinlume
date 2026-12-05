import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { prisma } from "../src/lib/db/prisma";
import { initializeTelemetry, shutdownTelemetry } from "../src/lib/observability";
import { runModerationExpiryWorker, type ModerationExpiryWorkerSummary } from "../src/server/workers/moderation-expiry-worker";

const usage = "Usage: npm run moderation:expire -- [--limit=1..100]";

export function parseModerationExpiryArguments(args: readonly string[]): { maxActions: number } {
  if (args.length === 0) return { maxActions: 50 };
  if (args.length !== 1 || !/^--limit=(?:[1-9]|[1-9][0-9]|100)$/.test(args[0] ?? "")) throw new Error(usage);
  return { maxActions: Number(args[0]!.slice("--limit=".length)) };
}

export function moderationExpiryExitCode(summary: ModerationExpiryWorkerSummary): number {
  if (summary.state === "OVERLAP") return 0;
  return summary.state === "SUCCEEDED" && summary.failed === 0 && !summary.continuationRequired ? 0 : 1;
}

async function run(): Promise<void> {
  const { maxActions } = parseModerationExpiryArguments(process.argv.slice(2));
  const controller = new AbortController();
  let signal: "SIGINT" | "SIGTERM" | undefined;
  const onSigint = () => { signal ??= "SIGINT"; controller.abort(); };
  const onSigterm = () => { signal ??= "SIGTERM"; controller.abort(); };
  process.once("SIGINT", onSigint); process.once("SIGTERM", onSigterm);
  const summary = await runModerationExpiryWorker({ maxActions, signal: controller.signal }).finally(() => {
    process.off("SIGINT", onSigint); process.off("SIGTERM", onSigterm);
  });
  const exitCode = signal ? (signal === "SIGINT" ? 130 : 143) : moderationExpiryExitCode(summary);
  process.stdout.write(`${JSON.stringify({
    task: "moderation.expiry",
    healthy: exitCode === 0,
    exitCode,
    ...(signal ? { signal } : {}),
    summary: {
      ...summary,
      ...(summary.fencingToken === undefined ? {} : { fencingToken: summary.fencingToken.toString(10) }),
      errors: Object.fromEntries(summary.errors),
    },
  })}\n`);
  process.exitCode = exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
  initializeTelemetry();
  void run().catch(() => {
    process.stderr.write("Moderation expiry could not run. Check database configuration and retry.\n");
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
