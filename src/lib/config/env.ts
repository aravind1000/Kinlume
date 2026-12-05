import { z } from "zod";
import { telemetryEnvFields, validateTelemetryEnvironment } from "@/lib/observability/config";

const LOCAL_AUTH_SECRET = "nexus-local-development-secret-change-me";
const LOCAL_LAUNCH_INVITATION_HMAC_SECRET = "nexion-local-launch-invitation-hmac-change-me";
const LOCAL_LEGAL_EVIDENCE_HMAC_SECRET = "nexion-local-legal-evidence-hmac-change-me";
const EXAMPLE_AUTH_SECRET = "replace-with-at-least-32-random-characters";

const optionalString = z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(1).optional(),
);

const optionalSecret = z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().min(1).optional(),
);

function containsControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const point = character.codePointAt(0)!;
    return point <= 0x1f || (point >= 0x7f && point <= 0x9f) || point === 0x2028 || point === 0x2029;
  });
}

const singleLineString = z.string().refine(
  (value) => !containsControlCharacters(value),
  "must not contain control characters",
);

const absentIfBlank = (value: unknown): unknown => typeof value === "string" && /^ *$/.test(value) ? undefined : value;

const smtpHost = singleLineString.pipe(z.string().trim().min(1).max(253).regex(
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/,
  "must be a hostname without a protocol, credentials, port, or path",
)).transform((value) => value.toLowerCase());

const smtpUser = z.preprocess(absentIfBlank, singleLineString.pipe(z.string().trim().max(254).email()).optional());
const smtpPassword = z.preprocess(absentIfBlank, singleLineString.pipe(z.string().min(1).max(1024)).optional());

function decimalEnvironmentNumber(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return !containsControlCharacters(value) && /^ *\d+ *$/.test(value) ? Number(value) : value;
}

function senderMailbox(value: string): string {
  const bracketed = value.match(/^([^<>]*)<([^<>]+)>$/);
  if (!bracketed) return value;
  const name = bracketed[1]!.trim();
  // Reject address lists or malformed quoted display names before a mail
  // transport can interpret them as a different sender than we validated.
  if (/[",;]/.test(name) && !/^"(?:[^"\\]|\\.)*"$/.test(name)) return value;
  return bracketed[2]!.trim();
}

const EMAIL_QUEUE_KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type EmailQueueKeyConfiguration = Readonly<{
  activeKeyId?: string;
  keys: ReadonlyMap<string, Buffer>;
}>;

class EmailQueueKeyConfigurationError extends Error {
  constructor(
    readonly field: "EMAIL_QUEUE_KEY_ID" | "EMAIL_QUEUE_ENCRYPTION_KEY" | "EMAIL_QUEUE_DECRYPTION_KEYS",
    message: string,
  ) {
    super(message);
    this.name = "EmailQueueKeyConfigurationError";
  }
}

function decodeCanonicalQueueKey(value: string, field: EmailQueueKeyConfigurationError["field"]): Buffer {
  let decoded: Buffer;
  try {
    decoded = Buffer.from(value, "base64");
  } catch {
    throw new EmailQueueKeyConfigurationError(field, "must be canonical base64 for exactly 32 bytes");
  }
  if (decoded.length !== 32 || decoded.toString("base64") !== value) {
    throw new EmailQueueKeyConfigurationError(field, "must be canonical base64 for exactly 32 bytes");
  }
  return decoded;
}

function parseRetiredQueueKeys(source: string): Array<readonly [string, string]> {
  const input = source.trim();
  let cursor = 0;
  let closed = false;
  const entries: Array<readonly [string, string]> = [];
  const identifiers = new Set<string>();
  const skipWhitespace = (): void => {
    while (cursor < input.length && /\s/.test(input[cursor]!)) cursor += 1;
  };
  const fail = (message: string): never => {
    throw new EmailQueueKeyConfigurationError("EMAIL_QUEUE_DECRYPTION_KEYS", message);
  };
  const consume = (character: string): void => {
    skipWhitespace();
    if (input[cursor] !== character) fail("must be a JSON object of key IDs to canonical base64 keys");
    cursor += 1;
  };
  const readQuoted = (kind: "id" | "key"): string => {
    skipWhitespace();
    if (input[cursor] !== '"') fail("must be a JSON object of key IDs to canonical base64 keys");
    cursor += 1;
    const start = cursor;
    while (cursor < input.length && input[cursor] !== '"') {
      if (input[cursor] === "\\") fail("must not contain escaped key IDs or key material");
      cursor += 1;
    }
    if (cursor >= input.length) fail("must be valid JSON");
    const value = input.slice(start, cursor);
    cursor += 1;
    if (kind === "id" && !EMAIL_QUEUE_KEY_ID_PATTERN.test(value)) fail("contains an invalid key ID");
    return value;
  };

  consume("{");
  skipWhitespace();
  if (input[cursor] === "}") {
    cursor += 1;
    skipWhitespace();
    if (cursor !== input.length) fail("must be valid JSON");
    return entries;
  }
  while (cursor < input.length) {
    const keyId = readQuoted("id");
    if (identifiers.has(keyId)) fail("contains a duplicate key ID");
    identifiers.add(keyId);
    consume(":");
    const material = readQuoted("key");
    entries.push([keyId, material]);
    skipWhitespace();
    if (input[cursor] === "}") {
      cursor += 1;
      closed = true;
      break;
    }
    if (input[cursor] !== ",") fail("must be valid JSON");
    cursor += 1;
  }
  if (!closed) fail("must be valid JSON");
  skipWhitespace();
  if (cursor !== input.length) fail("must be valid JSON");
  return entries;
}

export function parseEmailQueueKeyConfiguration(input: {
  activeKeyId?: string;
  activeKey?: string;
  decryptionKeys?: string;
}): EmailQueueKeyConfiguration {
  const retiredEntries = parseRetiredQueueKeys(input.decryptionKeys ?? "{}");
  if (Boolean(input.activeKeyId) !== Boolean(input.activeKey)) {
    throw new EmailQueueKeyConfigurationError(
      input.activeKeyId ? "EMAIL_QUEUE_ENCRYPTION_KEY" : "EMAIL_QUEUE_KEY_ID",
      "must be provided together with the active email queue key",
    );
  }
  if (input.activeKeyId && !EMAIL_QUEUE_KEY_ID_PATTERN.test(input.activeKeyId)) {
    throw new EmailQueueKeyConfigurationError("EMAIL_QUEUE_KEY_ID", "must be a bounded key identifier");
  }

  const keys = new Map<string, Buffer>();
  const materials = new Set<string>();
  for (const [keyId, material] of retiredEntries) {
    const decoded = decodeCanonicalQueueKey(material, "EMAIL_QUEUE_DECRYPTION_KEYS");
    const fingerprint = decoded.toString("hex");
    if (materials.has(fingerprint)) {
      throw new EmailQueueKeyConfigurationError("EMAIL_QUEUE_DECRYPTION_KEYS", "must contain unique key material");
    }
    materials.add(fingerprint);
    keys.set(keyId, decoded);
  }

  if (input.activeKeyId && input.activeKey) {
    if (keys.has(input.activeKeyId)) {
      throw new EmailQueueKeyConfigurationError("EMAIL_QUEUE_DECRYPTION_KEYS", "must not repeat the active key ID");
    }
    const active = decodeCanonicalQueueKey(input.activeKey, "EMAIL_QUEUE_ENCRYPTION_KEY");
    const fingerprint = active.toString("hex");
    if (materials.has(fingerprint)) {
      throw new EmailQueueKeyConfigurationError("EMAIL_QUEUE_DECRYPTION_KEYS", "must contain unique key material");
    }
    keys.set(input.activeKeyId, active);
  }
  return { activeKeyId: input.activeKeyId, keys };
}

const senderIdentity = singleLineString.pipe(z.string().trim().min(3).max(320).refine(
  (value) => z.string().email().safeParse(senderMailbox(value)).success,
  "must be an email address or a display name followed by <email@example.com>",
));

const databaseUrl = z.string().url().refine(
  (value) => ["postgres:", "postgresql:"].includes(new URL(value).protocol),
  "must be a PostgreSQL connection URL",
);

const serverEnvSchema = z.object({
  ...telemetryEnvFields,
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  NEXT_PHASE: optionalString,
  DATABASE_URL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    databaseUrl.optional(),
  ),
  AUTH_SECRET: z.string().min(32).default(LOCAL_AUTH_SECRET),
  NEXTAUTH_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  AI_PROVIDER: z.enum(["mock", "openai-compatible", "gemini"]).default("mock"),
  AI_API_KEY: optionalSecret,
  AI_MODEL: z.string().default("gpt-4.1-mini"),
  AI_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  GEMINI_MODEL: z.string().regex(/^gemini-[a-z0-9.-]+$/).default("gemini-3.5-flash-lite"),
  AI_EXTERNAL_PRIVATE_CONTENT: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  STORAGE_PROVIDER: z.enum(["local", "s3"]).default("local"),
  STORAGE_ENDPOINT: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().url().optional(),
  ),
  STORAGE_BUCKET: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().min(3).optional(),
  ),
  STORAGE_ACCESS_KEY: optionalSecret,
  STORAGE_SECRET_KEY: optionalSecret,
  STORAGE_REGION: z.string().trim().min(1).default("us-east-1"),
  PAYMENT_PROVIDER: z.enum(["mock", "stripe-compatible", "razorpay"]).default("mock"),
  PAYMENT_KEY_ID: optionalString,
  PAYMENT_SECRET: optionalSecret,
  PAYMENT_WEBHOOK_SECRET: optionalSecret,
  PAYMENT_PRICE_PRO: optionalString,
  PAYMENT_PRICE_ELITE: optionalString,
  PAYMENT_PRICE_BUSINESS: optionalString,
  PAYMENT_SUBSCRIPTION_CYCLES: z.preprocess(decimalEnvironmentNumber, z.number().int().min(1).max(120).default(120)),
  EMAIL_PROVIDER: z.enum(["console", "capture", "http", "smtp"]).default("console"),
  EMAIL_API_KEY: optionalSecret,
  EMAIL_FROM: z.preprocess(
    absentIfBlank,
    senderIdentity.optional(),
  ),
  SMTP_HOST: smtpHost.default("smtp.gmail.com"),
  SMTP_PORT: z.preprocess(decimalEnvironmentNumber, z.number().int().refine(
    (value) => value === 465 || value === 587,
    "must be 465 (implicit TLS) or 587 (required STARTTLS)",
  ).default(587)),
  SMTP_USER: smtpUser,
  SMTP_PASSWORD: smtpPassword,
  SMTP_TIMEOUT_MS: z.preprocess(decimalEnvironmentNumber, z.number().int().min(1000).max(8000).default(8000)),
  EMAIL_QUEUE_KEY_ID: optionalString,
  EMAIL_QUEUE_ENCRYPTION_KEY: optionalSecret,
  EMAIL_QUEUE_DECRYPTION_KEYS: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? "{}" : value,
    z.string().default("{}"),
  ),
  MODERATION_PROVIDER: z.enum(["deterministic", "http"]).default("deterministic"),
  MODERATION_API_URL: z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().url().optional(),
  ),
  MODERATION_API_KEY: optionalSecret,
  MODERATION_MODEL: z.string().trim().min(1).max(128).default("safety-v1"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  TRUST_PROXY_MODE: z.enum(["none", "single"]).default("none"),
  RATE_LIMIT_PROVIDER: z.enum(["memory", "database"]).default("memory"),
  REGISTRATION_MODE: z.enum(["open", "invitation-only", "closed"]).default("open"),
  LAUNCH_INVITATION_HMAC_SECRET: z.string().min(32).default(LOCAL_LAUNCH_INVITATION_HMAC_SECRET),
  LEGAL_EVIDENCE_HMAC_SECRET: z.string().min(32).default(LOCAL_LEGAL_EVIDENCE_HMAC_SECRET),
  ALLOW_INSECURE_PRODUCTION_PROVIDERS: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
}).superRefine((env, context) => {
  validateTelemetryEnvironment(env, context);
  const requireValue = (value: unknown, path: string, provider: string): void => {
    if (value) return;
    context.addIssue({
      code: "custom",
      path: [path],
      message: `is required when ${provider} is selected`,
    });
  };

  if (env.AI_PROVIDER === "openai-compatible") {
    requireValue(env.AI_API_KEY, "AI_API_KEY", "AI_PROVIDER=openai-compatible");
  }
  if (env.AI_PROVIDER === "gemini") requireValue(env.AI_API_KEY, "AI_API_KEY", "AI_PROVIDER=gemini");
  if (env.STORAGE_PROVIDER === "s3") {
    requireValue(env.STORAGE_ENDPOINT, "STORAGE_ENDPOINT", "STORAGE_PROVIDER=s3");
    requireValue(env.STORAGE_BUCKET, "STORAGE_BUCKET", "STORAGE_PROVIDER=s3");
    requireValue(env.STORAGE_ACCESS_KEY, "STORAGE_ACCESS_KEY", "STORAGE_PROVIDER=s3");
    requireValue(env.STORAGE_SECRET_KEY, "STORAGE_SECRET_KEY", "STORAGE_PROVIDER=s3");
    if (env.STORAGE_ENDPOINT) {
      const endpoint = new URL(env.STORAGE_ENDPOINT);
      if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        context.addIssue({ code: "custom", path: ["STORAGE_ENDPOINT"], message: "must be an HTTP(S) endpoint without credentials, query, or fragment" });
      }
      if (env.NODE_ENV === "production" && endpoint.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) {
        context.addIssue({ code: "custom", path: ["STORAGE_ENDPOINT"], message: "must use HTTPS for remote production storage" });
      }
    }
  }
  if (env.PAYMENT_PROVIDER === "stripe-compatible") {
    requireValue(env.PAYMENT_SECRET, "PAYMENT_SECRET", "PAYMENT_PROVIDER=stripe-compatible");
    for (const field of ["PAYMENT_WEBHOOK_SECRET", "PAYMENT_PRICE_PRO", "PAYMENT_PRICE_ELITE", "PAYMENT_PRICE_BUSINESS"] as const) {
      requireValue(env[field], field, "PAYMENT_PROVIDER=stripe-compatible");
    }
    const prices = [env.PAYMENT_PRICE_PRO, env.PAYMENT_PRICE_ELITE, env.PAYMENT_PRICE_BUSINESS].filter((price): price is string => Boolean(price));
    if (prices.some((price) => !/^price_[A-Za-z0-9]+$/.test(price)) || new Set(prices).size !== prices.length) {
      context.addIssue({ code: "custom", path: ["PAYMENT_PRICE_PRO"], message: "PAYMENT_PRICE_* must be distinct Stripe price IDs" });
    }
  }
  if (env.PAYMENT_PROVIDER === "razorpay") {
    for (const field of ["PAYMENT_KEY_ID", "PAYMENT_SECRET", "PAYMENT_WEBHOOK_SECRET", "PAYMENT_PRICE_PRO", "PAYMENT_PRICE_ELITE", "PAYMENT_PRICE_BUSINESS"] as const) {
      requireValue(env[field], field, "PAYMENT_PROVIDER=razorpay");
    }
    if (env.PAYMENT_KEY_ID && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(env.PAYMENT_KEY_ID)) {
      context.addIssue({ code: "custom", path: ["PAYMENT_KEY_ID"], message: "must be a Razorpay test or live key ID" });
    }
    const prices = [env.PAYMENT_PRICE_PRO, env.PAYMENT_PRICE_ELITE, env.PAYMENT_PRICE_BUSINESS].filter((value): value is string => Boolean(value));
    if (prices.some((value) => !/^plan_[A-Za-z0-9]+$/.test(value)) || new Set(prices).size !== prices.length) {
      context.addIssue({ code: "custom", path: ["PAYMENT_PRICE_PRO"], message: "PAYMENT_PRICE_* must be distinct Razorpay plan IDs" });
    }
  }
  if (env.EMAIL_PROVIDER === "http") {
    requireValue(env.EMAIL_API_KEY, "EMAIL_API_KEY", "EMAIL_PROVIDER=http");
    requireValue(env.EMAIL_FROM, "EMAIL_FROM", "EMAIL_PROVIDER=http");
  }
  if (env.EMAIL_PROVIDER === "smtp") {
    requireValue(env.SMTP_USER, "SMTP_USER", "EMAIL_PROVIDER=smtp");
    requireValue(env.SMTP_PASSWORD, "SMTP_PASSWORD", "EMAIL_PROVIDER=smtp");
    requireValue(env.EMAIL_FROM, "EMAIL_FROM", "EMAIL_PROVIDER=smtp");
    if (env.SMTP_HOST === "smtp.gmail.com") {
      if (env.SMTP_PASSWORD && !/^[A-Za-z]{16}$/.test(env.SMTP_PASSWORD.replace(/ /g, ""))) {
        context.addIssue({ code: "custom", path: ["SMTP_PASSWORD"], message: "must be a 16-letter Gmail app password, not the account password" });
      }
      if (env.EMAIL_FROM && env.SMTP_USER && senderMailbox(env.EMAIL_FROM).toLowerCase() !== env.SMTP_USER.toLowerCase()) {
        context.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "must use the same mailbox as SMTP_USER when using Gmail SMTP" });
      }
    }
  }
  if (env.MODERATION_PROVIDER === "http") {
    requireValue(env.MODERATION_API_URL, "MODERATION_API_URL", "MODERATION_PROVIDER=http");
    requireValue(env.MODERATION_API_KEY, "MODERATION_API_KEY", "MODERATION_PROVIDER=http");
    if (env.MODERATION_API_URL) {
      const endpoint = new URL(env.MODERATION_API_URL);
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        context.addIssue({ code: "custom", path: ["MODERATION_API_URL"], message: "must be a canonical HTTPS URL without credentials, query, or fragment" });
      }
    }
  }
  try {
    parseEmailQueueKeyConfiguration({
      activeKeyId: env.EMAIL_QUEUE_KEY_ID,
      activeKey: env.EMAIL_QUEUE_ENCRYPTION_KEY,
      decryptionKeys: env.EMAIL_QUEUE_DECRYPTION_KEYS,
    });
  } catch (error) {
    const configurationError = error as EmailQueueKeyConfigurationError;
    context.addIssue({
      code: "custom",
      path: [configurationError.field ?? "EMAIL_QUEUE_ENCRYPTION_KEY"],
      message: configurationError.message || "is invalid",
    });
  }

  // Runtime secrets are injected when an immutable image starts. Do not require
  // them while Next.js is producing that image.
  if (env.NODE_ENV !== "production" || env.NEXT_PHASE === "phase-production-build") return;

  requireValue(env.DATABASE_URL, "DATABASE_URL", "NODE_ENV=production");
  requireValue(env.EMAIL_QUEUE_KEY_ID, "EMAIL_QUEUE_KEY_ID", "NODE_ENV=production");
  requireValue(env.EMAIL_QUEUE_ENCRYPTION_KEY, "EMAIL_QUEUE_ENCRYPTION_KEY", "NODE_ENV=production");
  if (env.REGISTRATION_MODE === "open") {
    context.addIssue({
      code: "custom",
      path: ["REGISTRATION_MODE"],
      message: "must equal invitation-only or closed for a public production runtime",
    });
  }
  if (
    env.AUTH_SECRET === LOCAL_AUTH_SECRET
    || env.AUTH_SECRET === EXAMPLE_AUTH_SECRET
    || /(?:change[-_ ]?me|replace[-_ ]?with|placeholder)/i.test(env.AUTH_SECRET)
    || new Set(env.AUTH_SECRET).size < 12
  ) {
    context.addIssue({
      code: "custom",
      path: ["AUTH_SECRET"],
      message: "must be a generated high-entropy production secret and not an example value",
    });
  }

  for (const [path, value, localValue] of [
    ["LAUNCH_INVITATION_HMAC_SECRET", env.LAUNCH_INVITATION_HMAC_SECRET, LOCAL_LAUNCH_INVITATION_HMAC_SECRET],
    ["LEGAL_EVIDENCE_HMAC_SECRET", env.LEGAL_EVIDENCE_HMAC_SECRET, LOCAL_LEGAL_EVIDENCE_HMAC_SECRET],
  ] as const) {
    if (value === localValue || /(?:change[-_ ]?me|replace[-_ ]?with|placeholder)/i.test(value) || new Set(value).size < 12) {
      context.addIssue({
        code: "custom",
        path: [path],
        message: "must be a generated high-entropy production secret and not a local or example value",
      });
    }
  }

  const applicationUrls = [
    ["NEXTAUTH_URL", env.NEXTAUTH_URL],
    ["NEXT_PUBLIC_APP_URL", env.NEXT_PUBLIC_APP_URL],
  ] as const;
  for (const [path, value] of applicationUrls) {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !loopback) {
      context.addIssue({ code: "custom", path: [path], message: "must use HTTPS in production" });
    }
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
      context.addIssue({
        code: "custom",
        path: [path],
        message: "must be a canonical origin without credentials, path, query, or fragment",
      });
    }
  }
  if (new URL(env.NEXTAUTH_URL).origin !== new URL(env.NEXT_PUBLIC_APP_URL).origin) {
    context.addIssue({
      code: "custom",
      path: ["NEXT_PUBLIC_APP_URL"],
      message: "must use the same origin as NEXTAUTH_URL",
    });
  }
  const publicAppUrl = new URL(env.NEXT_PUBLIC_APP_URL);
  const publicAppIsLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(publicAppUrl.hostname);
  if (!publicAppIsLoopback && env.TRUST_PROXY_MODE !== "single") {
    context.addIssue({
      code: "custom",
      path: ["TRUST_PROXY_MODE"],
      message: "must equal single for a public production origin behind the required edge",
    });
  }

  const unsafeProviders = [
    env.AI_PROVIDER === "mock" ? "AI_PROVIDER=mock" : null,
    env.EMAIL_PROVIDER === "http" || env.EMAIL_PROVIDER === "smtp" ? null : `EMAIL_PROVIDER=${env.EMAIL_PROVIDER}`,
    env.PAYMENT_PROVIDER === "mock" ? "PAYMENT_PROVIDER=mock" : null,
    env.STORAGE_PROVIDER === "local" ? "STORAGE_PROVIDER=local" : null,
    env.RATE_LIMIT_PROVIDER === "memory" ? "RATE_LIMIT_PROVIDER=memory" : null,
    env.MODERATION_PROVIDER === "deterministic" ? "MODERATION_PROVIDER=deterministic" : null,
  ].filter((provider): provider is string => provider !== null);
  if (unsafeProviders.length > 0 && !env.ALLOW_INSECURE_PRODUCTION_PROVIDERS) {
    context.addIssue({
      code: "custom",
      path: ["ALLOW_INSECURE_PRODUCTION_PROVIDERS"],
      message: `must be explicitly set to true to run development providers in production (${unsafeProviders.join(", ")})`,
    });
  }
}).transform((env) => ({
  ...env,
  // Gmail displays app passwords in spaced groups. Other SMTP providers may
  // legitimately use spaces in their passwords, so never normalize those.
  SMTP_PASSWORD: env.EMAIL_PROVIDER === "smtp" && env.SMTP_HOST === "smtp.gmail.com"
    ? env.SMTP_PASSWORD?.replace(/ /g, "")
    : env.SMTP_PASSWORD,
}));

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Configuration diagnostics expose schema paths only, never rejected input or error text. */
export function serverEnvironmentFieldErrors(source: NodeJS.ProcessEnv): string[] {
  const result = serverEnvSchema.safeParse(source);
  if (result.success) return [];
  return [...new Set(result.error.issues.flatMap((issue) => {
    const field = issue.path[0];
    return typeof field === "string" && /^[A-Z][A-Z0-9_]*$/.test(field) ? [field] : [];
  }))].sort();
}

let cachedEnv: ServerEnv | undefined;

export function parseServerEnv(source: NodeJS.ProcessEnv): ServerEnv {
  const parsed = serverEnvSchema.safeParse(source);
  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join(", ");
    throw new Error(`Invalid server environment: ${summary}`);
  }

  return parsed.data;
}

export function getEnv(): ServerEnv {
  if (cachedEnv) return cachedEnv;

  cachedEnv = parseServerEnv(process.env);
  return cachedEnv;
}

export function resetEnvForTests(): void {
  cachedEnv = undefined;
}
