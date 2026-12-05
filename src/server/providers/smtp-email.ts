import { createHash } from "node:crypto";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { createTransport, type SMTPTransportOptions, type Transporter, type SMTPSentMessageInfo } from "nodemailer";
import { z } from "zod";
import { measureOperation } from "@/lib/observability";
import {
  EmailProviderError, interruptedDelivery, validateSendOptions,
  type EmailMessage, type EmailProvider, type EmailSendOptions,
} from "./email-contract";

type SmtpConfiguration = Readonly<{
  host: string; port: number; user: string; password: string; from: string; timeoutMs: number;
}>;

function smtpFailure(error: unknown): EmailProviderError {
  if (error instanceof EmailProviderError) return error;
  // Never propagate SMTP responses: they can contain credentials, addresses, or message content.
  const fields = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const status = typeof fields.responseCode === "number" ? fields.responseCode : 0;
  const code = typeof fields.code === "string" ? fields.code : "";
  if (typeof fields.response === "string" && /\b[45]\.4\.5\b/.test(fields.response)) {
    return new EmailProviderError("RATE_LIMITED", true, "SMTP sending limit reached", 60 * 60_000);
  }
  if (status >= 400 && status < 500) {
    return new EmailProviderError("UNAVAILABLE", true, "SMTP delivery is temporarily unavailable");
  }
  if (status >= 500 || ["EAUTH", "ENOAUTH", "EENVELOPE", "EMESSAGE", "ETLS", "ESOCKETTLS", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"].includes(code)) {
    return new EmailProviderError("REJECTED", false, "SMTP authentication, TLS, or delivery was rejected");
  }
  if (code === "ETIMEDOUT") return new EmailProviderError("TIMEOUT", true, "Email delivery timed out");
  return new EmailProviderError("TRANSPORT_ERROR", true, "SMTP connection is temporarily unavailable");
}

export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp";
  // SMTP has no idempotency API. A stable Message-ID aids correlation, not exactly-once delivery.
  readonly supportsIdempotentSend = false;

  constructor(private readonly config: SmtpConfiguration) {}

  async send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }> {
    return measureOperation("provider.email", { provider: "smtp" }, async () => {
      validateSendOptions(options);
      if (!z.string().email().safeParse(message.to).success || /[\r\n\0]/.test(message.to)
        || typeof message.subject !== "string" || /[\r\n\0]/.test(message.subject)
        || typeof message.text !== "string" || (message.html !== undefined && typeof message.html !== "string")) {
        throw new EmailProviderError("REJECTED", false, "Email delivery request is invalid");
      }
      const fromAddress = this.config.from.match(/<([^<>]+)>\s*$/)?.[1]?.trim() ?? this.config.from;
      const digest = createHash("sha256").update(options.idempotencyKey).digest("hex");
      const messageId = `<nexion-${digest}@${fromAddress.split("@").at(-1)}>`;
      return this.withTransport(options.signal, async (transport) => {
        const result = await transport.sendMail({
          from: this.config.from, to: message.to, subject: message.subject,
          text: message.text, html: message.html, messageId,
          envelope: { from: fromAddress, to: [message.to] },
          disableFileAccess: true, disableUrlAccess: true,
        });
        if (!result || result.messageId !== messageId
          || !Array.isArray(result.accepted) || !result.accepted.includes(message.to)
          || (Array.isArray(result.rejected) && result.rejected.length > 0)) {
          throw new EmailProviderError("INVALID_RESPONSE", true, "SMTP acceptance could not be confirmed");
        }
        return { messageId };
      });
    });
  }

  async verify(signal?: AbortSignal): Promise<void> {
    await this.withTransport(signal, async (transport) => {
      if (await transport.verify() !== true) {
        throw new EmailProviderError("INVALID_RESPONSE", true, "SMTP authentication could not be confirmed");
      }
    });
  }

  private async withTransport<T>(parent: AbortSignal | undefined, operation: (transport: Transporter<SMTPSentMessageInfo>) => Promise<T>): Promise<T> {
    if (parent?.aborted) throw interruptedDelivery(parent);
    const controller = new AbortController();
    const onParentAbort = () => controller.abort(parent?.reason);
    parent?.addEventListener("abort", onParentAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("SMTP timeout", "TimeoutError")), this.config.timeoutMs);
    let socket: Socket | undefined;
    let transport: Transporter<SMTPSentMessageInfo> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const secure = this.config.port === 465;
      const tls = { minVersion: "TLSv1.2" as const, rejectUnauthorized: true, servername: this.config.host };
      const settings: SMTPTransportOptions = {
        host: this.config.host, port: this.config.port, secure, requireTLS: !secure,
        ignoreTLS: false, opportunisticTLS: false, tls, forceAuth: true,
        auth: { user: this.config.user, pass: this.config.password },
        connectionTimeout: this.config.timeoutMs, greetingTimeout: this.config.timeoutMs,
        socketTimeout: this.config.timeoutMs, dnsTimeout: this.config.timeoutMs,
        logger: false, debug: false, transactionLog: false,
        disableFileAccess: true, disableUrlAccess: true,
        // Nodemailer's non-pooled close() does not close active sockets. Own the socket
        // so a worker abort/deadline really stops network activity, including during DNS/TLS.
        getSocket: (_settings, callback) => {
          if (controller.signal.aborted) { callback(interruptedDelivery(controller.signal), false); return; }
          const options = { host: this.config.host, port: this.config.port, signal: controller.signal };
          socket = secure ? connectTls({ ...options, ...tls }) : connectTcp(options);
          let completed = false;
          socket.once("error", (error) => {
            if (completed) return;
            completed = true;
            callback(error, false);
          });
          socket.once(secure ? "secureConnect" : "connect", () => {
            if (completed) return;
            completed = true;
            if (controller.signal.aborted) {
              socket?.destroy();
              callback(interruptedDelivery(controller.signal), false);
            } else {
              callback(null, { connection: socket, secured: secure });
            }
          });
        },
      };
      transport = createTransport(settings);
      return await new Promise<T>((resolve, reject) => {
        onAbort = () => {
          socket?.destroy();
          transport?.close();
          reject(interruptedDelivery(controller.signal));
        };
        controller.signal.addEventListener("abort", onAbort, { once: true });
        if (controller.signal.aborted) { onAbort(); return; }
        operation(transport!).then(resolve, reject);
      });
    } catch (error) {
      if (controller.signal.aborted) throw interruptedDelivery(controller.signal);
      throw smtpFailure(error);
    } finally {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
      if (onAbort) controller.signal.removeEventListener("abort", onAbort);
      socket?.destroy();
      transport?.close();
    }
  }
}
