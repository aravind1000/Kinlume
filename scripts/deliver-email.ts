import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { initializeTelemetry, shutdownTelemetry } from "../src/lib/observability";
import {
  emailCommandJsonSummary,
  emailDeliveryExitCode,
  failedEmailCommandSummary,
  parseEmailDeliveryArguments,
} from "../src/server/workers/email-delivery-command";
import { runEmailDeliveryWatch } from "../src/server/workers/email-delivery-watch";
import type {
  EmailDeliveryWorkerOptions,
  EmailWorkerJsonSummary,
  EmailWorkerSummary,
} from "../src/server/workers/email-delivery-worker";

export { emailDeliveryExitCode, parseEmailDeliveryArguments } from "../src/server/workers/email-delivery-command";

type DeliverySignal = "SIGINT" | "SIGTERM";

type SignalSource = Readonly<{
  once: (signal: DeliverySignal, listener: () => void) => unknown;
  off: (signal: DeliverySignal, listener: () => void) => unknown;
}>;

export type EmailDeliveryCommandDependencies = Readonly<{
  runWorker: (options: EmailDeliveryWorkerOptions) => Promise<EmailWorkerSummary>;
  disconnect: () => Promise<void>;
  writeLine: (line: string) => void;
  signalSource: SignalSource;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}>;

type CommandOutput = Readonly<{
  task: "email.delivery";
  healthy: boolean;
  exitCode: number;
  signal?: DeliverySignal;
  watching?: true;
  summary: EmailWorkerJsonSummary;
}>;

function addFailure(summary: EmailWorkerSummary, code: string): EmailWorkerSummary {
  const errors = new Map(summary.errors);
  errors.set(code, (errors.get(code) ?? 0) + 1);
  return { ...summary, state: "FAILED", errors };
}

function signalExitCode(signal: DeliverySignal): number {
  return signal === "SIGINT" ? 130 : 143;
}

const defaultDependencies: EmailDeliveryCommandDependencies = {
  runWorker: async (options) => {
    const { runEmailDeliveryWorker } = await import("../src/server/workers/email-delivery-worker");
    return runEmailDeliveryWorker(options);
  },
  disconnect: async () => {
    const { prisma } = await import("../src/lib/db/prisma");
    await prisma.$disconnect();
  },
  writeLine: (line) => { process.stdout.write(`${line}\n`); },
  signalSource: process,
};

export async function executeEmailDeliveryCommand(
  args: readonly string[],
  dependencies: EmailDeliveryCommandDependencies = defaultDependencies,
): Promise<number> {
  const controller = new AbortController();
  let receivedSignal: DeliverySignal | undefined;
  let summary: EmailWorkerSummary;
  let argumentFailure = false;
  let sigintInstalled = false;
  let sigtermInstalled = false;
  let watching = false;

  const onSigint = () => {
    receivedSignal ??= "SIGINT";
    controller.abort();
  };
  const onSigterm = () => {
    receivedSignal ??= "SIGTERM";
    controller.abort();
  };

  try {
    let options: ReturnType<typeof parseEmailDeliveryArguments>;
    try {
      options = parseEmailDeliveryArguments(args);
      watching = "watch" in options;
    } catch {
      argumentFailure = true;
      summary = failedEmailCommandSummary("ARGUMENTS_INVALID");
      return await finish();
    }

    try {
      dependencies.signalSource.once("SIGINT", onSigint);
      sigintInstalled = true;
      dependencies.signalSource.once("SIGTERM", onSigterm);
      sigtermInstalled = true;
    } catch {
      summary = failedEmailCommandSummary("SIGNAL_HANDLER_FAILURE");
      return await finish();
    }
    try {
      summary = "watch" in options
        ? await runEmailDeliveryWatch({ maxDispatches: options.limit, intervalMs: options.intervalMs, signal: controller.signal }, {
          runWorker: dependencies.runWorker,
          report: (report) => dependencies.writeLine(JSON.stringify(report)),
          wait: dependencies.wait,
          now: dependencies.now,
        })
        : await dependencies.runWorker({ maxDispatches: options.limit, signal: controller.signal });
    } catch {
      summary = failedEmailCommandSummary("COMMAND_FAILURE");
    }
    return await finish();
  } finally {
    if (sigintInstalled) {
      try { dependencies.signalSource.off("SIGINT", onSigint); } catch { /* Process cleanup is best effort after the summary. */ }
    }
    if (sigtermInstalled) {
      try { dependencies.signalSource.off("SIGTERM", onSigterm); } catch { /* Process cleanup is best effort after the summary. */ }
    }
  }

  async function finish(): Promise<number> {
    try {
      await dependencies.disconnect();
    } catch {
      summary = addFailure(summary!, "DISCONNECT_FAILED");
    }

    const exitCode = receivedSignal
      ? signalExitCode(receivedSignal)
      : argumentFailure
        ? 2
        : emailDeliveryExitCode(summary!);
    const output: CommandOutput = {
      task: "email.delivery",
      healthy: exitCode === 0,
      exitCode,
      ...(receivedSignal ? { signal: receivedSignal } : {}),
      ...(watching ? { watching: true } : {}),
      summary: emailCommandJsonSummary(summary!),
    };
    dependencies.writeLine(JSON.stringify(output));
    return exitCode;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
  initializeTelemetry();
  void executeEmailDeliveryCommand(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  }, () => {
    process.exitCode = 1;
  }).finally(async () => {
    try {
      await shutdownTelemetry();
    } catch {
      process.exitCode = 1;
    }
  });
}
