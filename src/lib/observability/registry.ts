import { API_ROUTE_TEMPLATES } from "./routes";

export const OPERATION_NAMES = [
  "http.request", "provider.ai", "provider.email", "provider.payment",
  "provider.storage", "provider.moderation", "worker.run", "stream.lifecycle",
  "health.readiness", "database.operations",
] as const;
export type OperationName = typeof OPERATION_NAMES[number];
export const WORKER_NAMES = ["email-delivery", "billing-reconciliation", "moderation-expiry", "storage-object-cleanup", "account-deletion-cleanup", "private-media-reconciliation"] as const;
export const OUTCOMES = ["success", "error", "fallback", "overlap", "interrupted", "unknown"] as const;
export const ERROR_CODES = ["none", "timeout", "aborted", "rate_limited", "authorization", "validation", "unavailable", "internal"] as const;

const values = {
  route: [...API_ROUTE_TEMPLATES, "/api/unknown"],
  method: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "unknown"],
  status: ["1xx", "2xx", "3xx", "4xx", "5xx", "unknown"],
  provider: ["mock", "openai-compatible", "gemini", "http", "smtp", "console", "capture", "stripe-compatible", "razorpay", "local", "s3", "deterministic", "unknown"],
  worker: [...WORKER_NAMES, "unknown"],
  action: ["open", "close", "reconnect", "reset", "rejected", "read", "write", "delete", "send", "request", "unknown"],
  outcome: OUTCOMES,
  error: ERROR_CODES,
} as const;
type AttributeKey = keyof typeof values;
export type OperationAttributes = Partial<{ [K in AttributeKey]: typeof values[K][number] }>;
const keys: Record<OperationName, readonly AttributeKey[]> = {
  "http.request": ["route", "method", "status", "outcome", "error"],
  "provider.ai": ["provider", "outcome", "error"],
  "provider.email": ["provider", "outcome", "error"],
  "provider.payment": ["provider", "outcome", "error"],
  "provider.storage": ["provider", "action", "outcome", "error"],
  "provider.moderation": ["provider", "outcome", "error"],
  "worker.run": ["worker", "outcome", "error"],
  "stream.lifecycle": ["action", "outcome", "error"],
  "health.readiness": ["outcome", "error"],
  "database.operations": ["outcome", "error"],
};
export function isOperationName(value: string): value is OperationName {
  return (OPERATION_NAMES as readonly string[]).includes(value);
}
export function sanitizeOperationAttributes(name: OperationName, attributes: Readonly<Record<string, unknown>>): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isOperationName(name)) return result;
  for (const key of keys[name]) {
    const value = attributes[key];
    if (value === undefined) continue;
    const allowed: readonly string[] = values[key];
    result[key] = typeof value === "string" && allowed.includes(value)
      ? value : key === "route" ? "/api/unknown" : key === "error" ? "internal" : "unknown";
  }
  return result;
}
export function errorCategory(error: unknown): typeof ERROR_CODES[number] {
  if (!error || typeof error !== "object") return "internal";
  const name = "name" in error ? error.name : undefined;
  if (name === "TimeoutError") return "timeout";
  if (name === "AbortError") return "aborted";
  const code = "code" in error ? error.code : undefined;
  if (code === "TIMEOUT" || code === "PROVIDER_TIMEOUT") return "timeout";
  if (code === "ABORTED") return "aborted";
  if (code === "RATE_LIMITED") return "rate_limited";
  if (code === "UNAVAILABLE" || code === "TRANSPORT_ERROR") return "unavailable";
  if (code === "INVALID_RESPONSE" || code === "REJECTED") return "validation";
  const status = "status" in error ? error.status : undefined;
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "authorization";
  if (status === 400 || status === 422 || name === "ZodError") return "validation";
  if (typeof status === "number" && status >= 500 && status <= 599) return "unavailable";
  return "internal";
}
