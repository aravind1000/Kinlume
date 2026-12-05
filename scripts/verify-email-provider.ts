import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import { EmailProviderError, type EmailProvider, type EmailProviderErrorCode } from "../src/server/providers/email-contract";

type VerificationSignal = "SIGINT" | "SIGTERM";

export type EmailVerificationCommandDependencies = Readonly<{
  getProvider: () => EmailProvider | Promise<EmailProvider>;
  writeLine: (line: string) => void;
  signalSource: Readonly<{
    once: (signal: VerificationSignal, listener: () => void) => unknown;
    off: (signal: VerificationSignal, listener: () => void) => unknown;
  }>;
}>;

const usage = "Usage: npm run email:verify -- [--help]. Checks SMTP connectivity and authentication only; never sends email.";

const providerMessages: Readonly<Record<EmailProviderErrorCode, string>> = {
  ABORTED: "SMTP verification was interrupted.",
  TRANSPORT_ERROR: "Unable to connect to the SMTP server. Check the hostname, port, and network access.",
  TIMEOUT: "SMTP verification timed out. Check the server and network access.",
  RATE_LIMITED: "The SMTP provider temporarily limited requests. Retry later.",
  UNAVAILABLE: "The SMTP provider is temporarily unavailable. Retry later.",
  REJECTED: "SMTP authentication or TLS validation was rejected. Check the account, app password, and server settings.",
  INVALID_RESPONSE: "The SMTP provider did not confirm successful authentication.",
};

type VerificationCode = EmailProviderErrorCode | "VERIFIED" | "HELP" | "ARGUMENTS_INVALID"
  | "CONFIGURATION_INVALID" | "PROVIDER_UNSUPPORTED" | "SIGNAL_HANDLER_FAILURE" | "VERIFICATION_FAILED";

type VerificationOutput = Readonly<{
  task: "email.verify";
  provider?: "smtp";
  healthy: boolean;
  verified: boolean;
  emailSent: false;
  exitCode: number;
  code: VerificationCode;
  message: string;
  signal?: VerificationSignal;
}>;

const defaultDependencies: EmailVerificationCommandDependencies = {
  getProvider: async () => {
    loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
    const { getEmailProvider } = await import("../src/server/providers/email");
    return getEmailProvider();
  },
  writeLine: (line) => { process.stdout.write(`${line}\n`); },
  signalSource: process,
};

function safeProviderFailure(error: unknown): { code: VerificationCode; message: string } {
  if (error instanceof EmailProviderError) {
    // Even an unexpected or malformed provider error must not print a raw
    // response, message, stack, credential, or a non-allowlisted error code.
    try {
      const code = error.code;
      if (Object.hasOwn(providerMessages, code)) return { code, message: providerMessages[code] };
    } catch { /* Fall through to a fixed, secret-free error. */ }
  }
  return { code: "VERIFICATION_FAILED", message: "SMTP verification failed. Check the email provider configuration." };
}

async function abortable<T>(operation: () => T | Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new EmailProviderError("ABORTED", true, providerMessages.ABORTED);
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(new EmailProviderError("ABORTED", true, providerMessages.ABORTED));
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve().then(() => {
        if (signal.aborted) throw new EmailProviderError("ABORTED", true, providerMessages.ABORTED);
        return operation();
      }).then(resolve, reject);
    });
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** A read-only SMTP check: never loads the queue worker or calls provider.send. */
export async function executeEmailVerificationCommand(
  args: readonly string[],
  dependencies: EmailVerificationCommandDependencies = defaultDependencies,
): Promise<number> {
  const controller = new AbortController();
  let receivedSignal: VerificationSignal | undefined;
  let checkingSmtp = false;
  let sigintInstalled = false;
  let sigtermInstalled = false;

  const interrupt = (signal: VerificationSignal): void => {
    receivedSignal ??= signal;
    controller.abort();
  };
  const onSigint = () => interrupt("SIGINT");
  const onSigterm = () => interrupt("SIGTERM");

  function finish(code: VerificationCode, message: string, requestedExitCode: number): number {
    const exitCode = receivedSignal === "SIGINT" ? 130 : receivedSignal === "SIGTERM" ? 143 : requestedExitCode;
    const verified = code === "VERIFIED" && !receivedSignal;
    const output: VerificationOutput = {
      task: "email.verify",
      ...(checkingSmtp ? { provider: "smtp" } : {}),
      healthy: verified,
      verified,
      emailSent: false,
      exitCode,
      code: receivedSignal ? "ABORTED" : code,
      message: receivedSignal ? providerMessages.ABORTED : message,
      ...(receivedSignal ? { signal: receivedSignal } : {}),
    };
    dependencies.writeLine(JSON.stringify(output));
    return exitCode;
  }

  if (args.length === 1 && args[0] === "--help") return finish("HELP", usage, 0);
  if (args.length !== 0) return finish("ARGUMENTS_INVALID", usage, 2);

  try {
    try {
      dependencies.signalSource.once("SIGINT", onSigint);
      sigintInstalled = true;
      dependencies.signalSource.once("SIGTERM", onSigterm);
      sigtermInstalled = true;
    } catch {
      return finish("SIGNAL_HANDLER_FAILURE", "Unable to install safe cancellation handlers.", 1);
    }

    let provider: EmailProvider;
    try {
      provider = await abortable(dependencies.getProvider, controller.signal);
      if (provider.name !== "smtp" || typeof provider.verify !== "function") {
        return finish("PROVIDER_UNSUPPORTED", "Select and configure EMAIL_PROVIDER=smtp to run this check.", 2);
      }
      checkingSmtp = true;
    } catch {
      return finish("CONFIGURATION_INVALID", "Email provider configuration is invalid. Check the SMTP settings and required server configuration.", 2);
    }

    try {
      await abortable(() => provider.verify!(controller.signal), controller.signal);
      return finish("VERIFIED", "SMTP connectivity and authentication succeeded. No email was sent; inbox delivery has not been tested.", 0);
    } catch (error) {
      const failure = safeProviderFailure(error);
      return finish(failure.code, failure.message, 1);
    }
  } finally {
    if (sigintInstalled) {
      try { dependencies.signalSource.off("SIGINT", onSigint); } catch { /* Best-effort signal cleanup. */ }
    }
    if (sigtermInstalled) {
      try { dependencies.signalSource.off("SIGTERM", onSigterm); } catch { /* Best-effort signal cleanup. */ }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void executeEmailVerificationCommand(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  }, () => {
    // Do not surface raw startup/runtime exceptions from a credentialed check.
    process.exitCode = 1;
  });
}
