import { getEnv } from "@/lib/config/env";
import { currentCorrelation } from "@/lib/observability/context";
import { errorCategory } from "@/lib/observability/registry";
import { routeTemplate } from "@/lib/observability/routes";

type LogLevel = "debug" | "info" | "warn" | "error";
type LogContext = Readonly<Record<string, unknown>>;

const REDACTED = "[REDACTED]";
const sensitiveFieldNames = new Set([
  "authorization",
  "cookie",
  "setcookie",
  "password",
  "passphrase",
  "secret",
  "authsecret",
  "token",
  "accesstoken",
  "refreshtoken",
  "sessiontoken",
  "apikey",
  "accesskey",
  "secretkey",
  "privatekey",
  "email",
  "recipient",
  "subject",
  "body",
  "prompt",
  "headers", "payload", "response", "request", "issues", "input", "output",
  "objectkey", "storagekey", "url", "endpoint", "cause", "stack", "details",
]);

const eventNames = new Set([
  "runtime.config.valid", "runtime.config.invalid", "runtime.config.insecure_provider_override",
  "api.request", "api.request.failed", "ai.provider.fallback", "moderation.expiry.action_apply_failed",
  "event_stream.open", "event_stream.close", "event_stream.error", "event_stream.open_failed",
  "account.deletion.cleanup_deferred", "email.local.accepted", "email.capture.accepted",
  "Connection introduction used the local fallback",
]);
const enumFields: Readonly<Record<string, readonly string[]>> = {
  method: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
  environment: ["development", "test", "staging", "production"],
  logLevel: ["debug", "info", "warn", "error"],
  outcome: ["success", "error", "closed", "reset", "aborted", "expired", "complete", "disconnected"],
  providers: ["ai", "email", "payment", "storage", "rate-limit", "moderation", "observability"],
  code: ["BAD_REQUEST", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "VALIDATION_ERROR", "RATE_LIMITED", "PLAN_LIMIT_REACHED", "LEGAL_ACCEPTANCE_REQUIRED", "EMAIL_VERIFICATION_REQUIRED", "UNSUPPORTED_MEDIA_TYPE", "INTERNAL_ERROR", "PROVIDER_ERROR", "CONTENT_HELD", "ADMIN_REAUTHENTICATION_REQUIRED"],
};

const severity: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function isSensitiveField(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return sensitiveFieldNames.has(normalized)
    || normalized.endsWith("password")
    || normalized.endsWith("secret")
    || normalized.endsWith("token")
    || normalized.endsWith("apikey");
}

function sanitizeText(value: string, field: string): string {
  if (field === "path") return routeTemplate(value);
  if (field === "requestId" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) return value;
  if (field === "traceId" && /^[0-9a-f]{32}$/u.test(value)) return value;
  if (field === "spanId" && /^[0-9a-f]{16}$/u.test(value)) return value;
  if (enumFields[field]?.includes(value)) return value;
  return REDACTED;
}

function sanitizeValue(value: unknown, seen = new WeakSet<object>(), depth = 0, field = ""): unknown {
  if (typeof value === "string") return sanitizeText(value, field);
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return REDACTED;
  if (value === undefined) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return serializeError(value);
  if (typeof value !== "object") return REDACTED;
  if (depth >= 6) return "[MaxDepth]";
  if (seen.has(value)) return "[Circular]";

  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeValue(item, seen, depth + 1, field));
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 50)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u.test(key)) continue;
    sanitized[key] = isSensitiveField(key) ? REDACTED : sanitizeValue(item, seen, depth + 1, key);
  }
  return sanitized;
}

function serializeError(error: unknown): Record<string, unknown> | undefined {
  if (!(error instanceof Error)) return undefined;
  return {
    category: errorCategory(error),
  };
}

function write(level: LogLevel, message: string, context: LogContext = {}): void {
  if (severity[level] < severity[getEnv().LOG_LEVEL]) return;

  const { error, ...contextWithoutError } = context;
  const safeContext = sanitizeValue({ ...contextWithoutError, ...currentCorrelation() }) as Record<string, unknown>;
  const payload = {
    ...safeContext,
    ...(error ? { error: serializeError(error) ?? sanitizeValue(error) } : {}),
    timestamp: new Date().toISOString(),
    level,
    message: eventNames.has(message) ? message : "application.event",
  };
  let entry: string;
  try {
    entry = JSON.stringify(payload);
  } catch {
    entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message: eventNames.has(message) ? message : "application.event",
      serializationError: true,
    });
  }

  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.info(entry);
}

export const logger = {
  debug: (message: string, context?: LogContext) => write("debug", message, context),
  info: (message: string, context?: LogContext) => write("info", message, context),
  warn: (message: string, context?: LogContext) => write("warn", message, context),
  error: (message: string, context?: LogContext) => write("error", message, context),
};
