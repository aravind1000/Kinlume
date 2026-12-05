export type EmailMessage = Readonly<{
  to: string;
  subject: string;
  text: string;
  html?: string;
  tags?: readonly string[];
}>;

export type EmailSendOptions = Readonly<{
  idempotencyKey: string;
  signal: AbortSignal;
}>;

export type EmailProviderErrorCode =
  | "ABORTED" | "TRANSPORT_ERROR" | "TIMEOUT" | "RATE_LIMITED"
  | "UNAVAILABLE" | "REJECTED" | "INVALID_RESPONSE";

export class EmailProviderError extends Error {
  constructor(
    readonly code: EmailProviderErrorCode,
    readonly retryable: boolean,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "EmailProviderError";
  }
}

export interface EmailProvider {
  readonly name: string;
  readonly supportsIdempotentSend: boolean;
  send(message: EmailMessage, options: EmailSendOptions): Promise<{ messageId: string }>;
  /** Authenticate/check connectivity only. Does not send mail or consume queue jobs. */
  verify?(signal?: AbortSignal): Promise<void>;
}

export function interruptedDelivery(signal: AbortSignal): EmailProviderError {
  const reason = signal.reason;
  const timedOut = !!reason && typeof reason === "object" && "name" in reason && reason.name === "TimeoutError";
  return timedOut
    ? new EmailProviderError("TIMEOUT", true, "Email delivery timed out")
    : new EmailProviderError("ABORTED", true, "Email delivery was interrupted");
}

export function validateSendOptions(options: EmailSendOptions): void {
  if (
    !options || typeof options.idempotencyKey !== "string"
    || options.idempotencyKey.length < 1 || options.idempotencyKey.length > 300
    || /[^\x21-\x7E]/.test(options.idempotencyKey) || !options.signal
  ) {
    throw new EmailProviderError("REJECTED", false, "Email delivery request is invalid");
  }
  if (options.signal.aborted) throw interruptedDelivery(options.signal);
}
