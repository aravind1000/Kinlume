import { z } from "zod";

export const telemetryEnvFields = {
  OBSERVABILITY_PROVIDER: z.enum(["console", "otlp"]).default("console"),
  OBSERVABILITY_OTLP_ENDPOINT: z.string().default(""),
  OBSERVABILITY_OTLP_HEADERS: z.string().max(16_384).default("{}"),
  OBSERVABILITY_TIMEOUT_MS: z.coerce.number().int().min(100).max(4_000).default(2_000),
  OBSERVABILITY_EXPORT_INTERVAL_MS: z.coerce.number().int().min(5_000).max(60_000).default(10_000),
  OBSERVABILITY_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(0.1),
  OBSERVABILITY_SERVICE_NAME: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u).default("nexion"),
  DEPLOYMENT_VERSION: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u).default("development"),
  DEPLOYMENT_ENVIRONMENT: z.enum(["development", "test", "staging", "production"]).default("development"),
};
export function parseTelemetryHeaders(value: string): Record<string, string> {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("Telemetry headers must be a JSON object"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Telemetry headers must be a JSON object");
  const entries = Object.entries(parsed);
  if (entries.length > 16 || entries.some(([key, item]) => (
    !/^(?:authorization|x-[a-z0-9-]{1,60})$/iu.test(key)
    || typeof item !== "string" || !item || item.length > 4096 || /[\u0000-\u001f\u007f]/u.test(item)
  ))) throw new Error("Telemetry headers contain an unsupported name or value");
  if (new Set(entries.map(([key]) => key.toLowerCase())).size !== entries.length) throw new Error("Telemetry headers contain duplicate names");
  return Object.fromEntries(entries) as Record<string, string>;
}

type TelemetryEnv = z.infer<z.ZodObject<typeof telemetryEnvFields>> & {
  NODE_ENV: string; NEXT_PHASE?: string; NEXT_PUBLIC_APP_URL: string; ALLOW_INSECURE_PRODUCTION_PROVIDERS: boolean;
};
export function validateTelemetryEnvironment(env: TelemetryEnv, context: z.RefinementCtx): void {
  const issue = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  try { parseTelemetryHeaders(env.OBSERVABILITY_OTLP_HEADERS); } catch { issue("OBSERVABILITY_OTLP_HEADERS", "must be a bounded JSON object of protected authorization/x- headers"); }
  if (env.OBSERVABILITY_PROVIDER === "otlp") {
    try {
      const url = new URL(env.OBSERVABILITY_OTLP_ENDPOINT);
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash) throw new Error();
    } catch { issue("OBSERVABILITY_OTLP_ENDPOINT", "must be an HTTPS collector base URL without credentials, query, or fragment (HTTP allowed only on loopback)"); }
  }
  if (env.NODE_ENV !== "production" || env.NEXT_PHASE === "phase-production-build") return;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(env.NEXT_PUBLIC_APP_URL).hostname);
  if (env.OBSERVABILITY_PROVIDER !== "otlp" && !(env.ALLOW_INSECURE_PRODUCTION_PROVIDERS && loopback)) {
    issue("OBSERVABILITY_PROVIDER", "must equal otlp outside an explicitly enabled local production harness");
  }
}
