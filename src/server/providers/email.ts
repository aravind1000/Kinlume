import { createHash } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/lib/config/env";
import { logger } from "@/lib/logging/logger";
import { measureOperation } from "@/lib/observability";
import { SmtpEmailProvider } from "./smtp-email";
import {
  EmailProviderError, interruptedDelivery, validateSendOptions,
  type EmailProvider, type EmailMessage, type EmailSendOptions,
} from "./email-contract";
export { EmailProviderError } from "./email-contract";
export type { EmailProvider, EmailProviderErrorCode, EmailMessage, EmailSendOptions } from "./email-contract";

const MAX_RETRY_AFTER_MS = 6 * 60 * 60_000;

function recipientHash(recipient: string): string {
  return createHash("sha256").update(recipient.trim().toLowerCase()).digest("hex").slice(0, 16);
}

function providerIdempotencyKey(value: string): string {
  return `nexion-email-${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function retryAfterMilliseconds(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) {
    const milliseconds = Number(value.trim()) * 1_000;
    if (!Number.isSafeInteger(milliseconds)) return MAX_RETRY_AFTER_MS;
    return Math.min(MAX_RETRY_AFTER_MS, milliseconds);
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, timestamp - Date.now()));
}

function responseError(response: Response): EmailProviderError {
  const retryAfterMs = retryAfterMilliseconds(response.headers.get("retry-after"));
  if (response.status === 408) return new EmailProviderError("TIMEOUT", true, "Email delivery timed out", retryAfterMs);
  if (response.status === 429) return new EmailProviderError("RATE_LIMITED", true, "Email delivery is temporarily rate limited", retryAfterMs);
  if (response.status >= 500) return new EmailProviderError("UNAVAILABLE", true, "Email delivery is temporarily unavailable", retryAfterMs);
  return new EmailProviderError("REJECTED", false, "Email provider rejected the delivery request");
}

class ConsoleEmailProvider implements EmailProvider {
  readonly name = "console";
  readonly supportsIdempotentSend = false;

  async send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }> {
    return measureOperation("provider.email", { provider: "console" }, async () => {
      validateSendOptions(options);
      const messageId = `local-email-${createHash("sha256").update(options.idempotencyKey).digest("hex")}`;
      logger.info("email.local.accepted", {
        messageId,
        recipientHash: recipientHash(message.to),
        tags: message.tags,
      });
      return { messageId };
    });
  }
}

export function getEmailCapturePath(baseDirectory = process.cwd()): string {
  return path.resolve(baseDirectory, ".nexus-data", "email-capture", "messages.jsonl");
}

class CaptureEmailProvider implements EmailProvider {
  readonly name = "capture";
  readonly supportsIdempotentSend = false;

  async send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }> {
    return measureOperation("provider.email", { provider: "capture" }, async () => {
      validateSendOptions(options);
      const idempotencyHash = createHash("sha256").update(options.idempotencyKey).digest("hex");
      const messageId = `captured-email-${idempotencyHash}`;
      const target = getEmailCapturePath();
      await mkdir(path.dirname(target), { recursive: true });
      if (options.signal.aborted) throw interruptedDelivery(options.signal);
      await appendFile(target, `${JSON.stringify({
        messageId,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        tags: message.tags,
        idempotencyHash,
        capturedAt: new Date().toISOString(),
      })}\n`, { encoding: "utf8", mode: 0o600 });
      if (options.signal.aborted) throw interruptedDelivery(options.signal);
      logger.info("email.capture.accepted", {
        messageId,
        recipientHash: recipientHash(message.to),
        tags: message.tags,
      });
      return { messageId };
    });
  }
}

class HttpEmailProvider implements EmailProvider {
  readonly name = "http";
  readonly supportsIdempotentSend = true;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }> {
    return measureOperation("provider.email", { provider: "http" }, async () => {
      validateSendOptions(options);
      const body = JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
        tags: message.tags?.map((name) => ({ name, value: "true" })),
      });
      let response: Response;
      try {
        response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": providerIdempotencyKey(options.idempotencyKey),
          },
          body,
          cache: "no-store",
          redirect: "error",
          signal: options.signal,
        });
      } catch {
        if (options.signal.aborted) throw interruptedDelivery(options.signal);
        throw new EmailProviderError("TRANSPORT_ERROR", true, "Email delivery is temporarily unavailable");
      }
      if (!response.ok) {
        const error = responseError(response);
        try {
          await response.body?.cancel();
        } catch {
          // The response body is not trusted and is intentionally discarded.
        }
        throw error;
      }
      const result: unknown = await response.json().catch(() => null);
      if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string" || !result.id.trim()) {
        throw new EmailProviderError("INVALID_RESPONSE", true, "Email provider acceptance could not be confirmed");
      }
      return { messageId: result.id };
    });
  }
}

export function getEmailProvider(): EmailProvider {
  const env = getEnv();
  if (env.EMAIL_PROVIDER === "smtp") {
    // getEnv fails closed when a selected provider's credentials are missing.
    return new SmtpEmailProvider({
      host: env.SMTP_HOST, port: env.SMTP_PORT,
      user: env.SMTP_USER!, password: env.SMTP_PASSWORD!, from: env.EMAIL_FROM!,
      timeoutMs: env.SMTP_TIMEOUT_MS,
    });
  }
  if (env.EMAIL_PROVIDER === "capture") return new CaptureEmailProvider();
  if (env.EMAIL_PROVIDER === "http" && env.EMAIL_API_KEY && env.EMAIL_FROM) {
    return new HttpEmailProvider(env.EMAIL_API_KEY, env.EMAIL_FROM);
  }
  return new ConsoleEmailProvider();
}
