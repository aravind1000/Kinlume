import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/lib/config/env";

const productionEnv = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://nexus:password@database.internal:5432/nexus",
  AUTH_SECRET: "G7vR2mQ9xL4kT8pC6nW3sJ5yH1dF0zUaB9eK2rMx",
  NEXTAUTH_URL: "https://nexus.example",
  NEXT_PUBLIC_APP_URL: "https://nexus.example",
  AI_PROVIDER: "openai-compatible",
  AI_API_KEY: "production-ai-key",
  EMAIL_PROVIDER: "http",
  EMAIL_API_KEY: "production-email-key",
  EMAIL_FROM: "Kinlume <noreply@nexus.example>",
  EMAIL_QUEUE_KEY_ID: "email-queue-2026-09",
  EMAIL_QUEUE_ENCRYPTION_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
  EMAIL_QUEUE_DECRYPTION_KEYS: "{}",
  PAYMENT_PROVIDER: "stripe-compatible",
  PAYMENT_SECRET: "production-payment-secret",
  PAYMENT_WEBHOOK_SECRET: "whsec-production-test-secret",
  PAYMENT_PRICE_PRO: "price_pro",
  PAYMENT_PRICE_ELITE: "price_elite",
  PAYMENT_PRICE_BUSINESS: "price_business",
  RATE_LIMIT_PROVIDER: "database",
  REGISTRATION_MODE: "invitation-only",
  LAUNCH_INVITATION_HMAC_SECRET: "launch-email-binding-key-with-at-least-32-characters",
  LEGAL_EVIDENCE_HMAC_SECRET: "legal-evidence-key-with-at-least-32-characters",
  STORAGE_PROVIDER: "s3",
  STORAGE_ENDPOINT: "https://objects.example",
  STORAGE_BUCKET: "nexus-production",
  STORAGE_ACCESS_KEY: "production-storage-access-key",
  STORAGE_SECRET_KEY: "production-storage-secret-key",
  MODERATION_PROVIDER: "http",
  MODERATION_API_URL: "https://moderation.example/v1/evaluate",
  MODERATION_API_KEY: "production-moderation-key",
  MODERATION_MODEL: "safety-v1",
  TRUST_PROXY_MODE: "single",
  OBSERVABILITY_PROVIDER: "otlp",
  OBSERVABILITY_OTLP_ENDPOINT: "https://collector.example",
  DEPLOYMENT_ENVIRONMENT: "production",
} as const;

describe("server environment validation", () => {
  it("rejects public console telemetry even with the local-provider override", () => {
    expect(() => parseServerEnv({ ...productionEnv, OBSERVABILITY_PROVIDER: "console", ALLOW_INSECURE_PRODUCTION_PROVIDERS: "true" })).toThrow(/OBSERVABILITY_PROVIDER/);
  });

  it.each([
    ["OBSERVABILITY_OTLP_ENDPOINT", "http://collector.example"],
    ["OBSERVABILITY_OTLP_ENDPOINT", "https://user:sentinel@collector.example"],
    ["OBSERVABILITY_OTLP_ENDPOINT", "https://collector.example?secret=sentinel"],
    ["OBSERVABILITY_TIMEOUT_MS", "60000"],
    ["OBSERVABILITY_EXPORT_INTERVAL_MS", "1"],
    ["OBSERVABILITY_SAMPLE_RATIO", "1.1"],
    ["OBSERVABILITY_OTLP_HEADERS", '{"host":"sentinel"}'],
    ["OBSERVABILITY_OTLP_HEADERS", '{"authorization":"sentinel\\r\\nInjected: true"}'],
  ])("rejects invalid telemetry %s without printing its value", (key, value) => {
    try {
      parseServerEnv({ ...productionEnv, [key]: value });
      expect.fail("Invalid telemetry configuration was accepted");
    } catch (error) {
      expect(String(error)).toContain(key);
      expect(String(error)).not.toContain("sentinel");
    }
  });
  it("accepts a complete production runtime environment", () => {
    expect(parseServerEnv(productionEnv)).toMatchObject({
      NODE_ENV: "production",
      DATABASE_URL: productionEnv.DATABASE_URL,
    });
  });

  it("rejects example secrets, missing databases, and insecure public origins in production", () => {
    expect(() => parseServerEnv({
      NODE_ENV: "production",
      AUTH_SECRET: "replace-with-at-least-32-random-characters",
      NEXTAUTH_URL: "http://nexus.example",
      NEXT_PUBLIC_APP_URL: "http://other.example",
    })).toThrow(/DATABASE_URL.*AUTH_SECRET.*HTTPS.*same origin/i);
  });

  it("requires credentials for configured external providers", () => {
    expect(() => parseServerEnv({
      NODE_ENV: "production",
      DATABASE_URL: productionEnv.DATABASE_URL,
      AUTH_SECRET: productionEnv.AUTH_SECRET,
      NEXTAUTH_URL: productionEnv.NEXTAUTH_URL,
      NEXT_PUBLIC_APP_URL: productionEnv.NEXT_PUBLIC_APP_URL,
      AI_PROVIDER: "openai-compatible",
      EMAIL_PROVIDER: "http",
      PAYMENT_PROVIDER: "stripe-compatible",
      STORAGE_PROVIDER: "s3",
    })).toThrow(/AI_API_KEY.*STORAGE_ENDPOINT.*STORAGE_BUCKET.*STORAGE_ACCESS_KEY.*STORAGE_SECRET_KEY.*PAYMENT_SECRET.*EMAIL_API_KEY.*EMAIL_FROM/i);
  });

  it("rejects an invalid production email sender identity", () => {
    expect(() => parseServerEnv({
      ...productionEnv,
      EMAIL_FROM: "Kinlume local sender",
    })).toThrow(/EMAIL_FROM.*email address/i);
  });

  it("requires a valid queue encryption key even when insecure providers are explicitly allowed", () => {
    expect(() => parseServerEnv({
      ...productionEnv,
      ALLOW_INSECURE_PRODUCTION_PROVIDERS: "true",
      EMAIL_QUEUE_ENCRYPTION_KEY: "",
    })).toThrow(/EMAIL_QUEUE_ENCRYPTION_KEY/i);
    expect(() => parseServerEnv({
      ...productionEnv,
      EMAIL_QUEUE_ENCRYPTION_KEY: "c2hvcnQ=",
    })).toThrow(/EMAIL_QUEUE_ENCRYPTION_KEY.*32 bytes|canonical base64/i);
  });

  it("accepts unique retired queue keys and rejects duplicate IDs or key material", () => {
    expect(parseServerEnv({
      ...productionEnv,
      EMAIL_QUEUE_DECRYPTION_KEYS: "{\"email-queue-2026-08\":\"ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=\"}",
    }).EMAIL_QUEUE_KEY_ID).toBe("email-queue-2026-09");
    expect(() => parseServerEnv({
      ...productionEnv,
      EMAIL_QUEUE_DECRYPTION_KEYS: `{"email-queue-2026-08":"${productionEnv.EMAIL_QUEUE_ENCRYPTION_KEY}"}`,
    })).toThrow(/EMAIL_QUEUE_DECRYPTION_KEYS.*unique/i);
    expect(() => parseServerEnv({
      ...productionEnv,
      EMAIL_QUEUE_DECRYPTION_KEYS: "{\"duplicate\":\"ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=\",\"duplicate\":\"QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU=\"}",
    })).toThrow(/EMAIL_QUEUE_DECRYPTION_KEYS.*duplicate/i);
  });

  it("rejects incomplete billing configuration and unsafe object endpoints", () => {
    expect(() => parseServerEnv({ ...productionEnv, PAYMENT_WEBHOOK_SECRET: "" })).toThrow(/PAYMENT_WEBHOOK_SECRET/);
    expect(() => parseServerEnv({ ...productionEnv, STORAGE_ENDPOINT: "http://objects.example" })).toThrow(/STORAGE_ENDPOINT.*HTTPS/);
    expect(() => parseServerEnv({ ...productionEnv, STORAGE_ENDPOINT: "https://user:secret@objects.example" })).toThrow(/STORAGE_ENDPOINT/);
    expect(() => parseServerEnv({ ...productionEnv, RATE_LIMIT_PROVIDER: "memory" })).toThrow(/RATE_LIMIT_PROVIDER=memory/);
    expect(() => parseServerEnv({ ...productionEnv, PAYMENT_PRICE_ELITE: productionEnv.PAYMENT_PRICE_PRO })).toThrow(/distinct Stripe price IDs/);
  });

  it("fails closed on development providers in production", () => {
    expect(() => parseServerEnv({
      NODE_ENV: "production",
      DATABASE_URL: productionEnv.DATABASE_URL,
      AUTH_SECRET: productionEnv.AUTH_SECRET,
      NEXTAUTH_URL: productionEnv.NEXTAUTH_URL,
      NEXT_PUBLIC_APP_URL: productionEnv.NEXT_PUBLIC_APP_URL,
    })).toThrow(/ALLOW_INSECURE_PRODUCTION_PROVIDERS.*AI_PROVIDER=mock.*EMAIL_PROVIDER=console.*PAYMENT_PROVIDER=mock.*STORAGE_PROVIDER=local.*MODERATION_PROVIDER=deterministic/i);
  });

  it("requires the explicit single-edge trust contract for a public production origin", () => {
    expect(() => parseServerEnv({
      ...productionEnv,
      TRUST_PROXY_MODE: "none",
    })).toThrow(/TRUST_PROXY_MODE.*single/i);
  });

  it("treats filesystem email capture as a test-only provider", () => {
    expect(() => parseServerEnv({
      ...productionEnv,
      EMAIL_PROVIDER: "capture",
    })).toThrow(/ALLOW_INSECURE_PRODUCTION_PROVIDERS.*EMAIL_PROVIDER=capture/i);
  });

  it("rejects long but low-entropy authentication secrets", () => {
    expect(() => parseServerEnv({
      ...productionEnv,
      AUTH_SECRET: "a".repeat(64),
    })).toThrow(/AUTH_SECRET.*high-entropy/i);
  });

  it("allows an explicit insecure-provider override for a production-like local evaluation", () => {
    expect(parseServerEnv({
      NODE_ENV: "production",
      DATABASE_URL: productionEnv.DATABASE_URL,
      AUTH_SECRET: productionEnv.AUTH_SECRET,
      NEXTAUTH_URL: "http://localhost:3000",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      ALLOW_INSECURE_PRODUCTION_PROVIDERS: "true",
      REGISTRATION_MODE: "invitation-only",
      LAUNCH_INVITATION_HMAC_SECRET: productionEnv.LAUNCH_INVITATION_HMAC_SECRET,
      LEGAL_EVIDENCE_HMAC_SECRET: productionEnv.LEGAL_EVIDENCE_HMAC_SECRET,
      EMAIL_QUEUE_KEY_ID: productionEnv.EMAIL_QUEUE_KEY_ID,
      EMAIL_QUEUE_ENCRYPTION_KEY: productionEnv.EMAIL_QUEUE_ENCRYPTION_KEY,
      EMAIL_QUEUE_DECRYPTION_KEYS: productionEnv.EMAIL_QUEUE_DECRYPTION_KEYS,
    })).toMatchObject({
      NODE_ENV: "production",
      ALLOW_INSECURE_PRODUCTION_PROVIDERS: true,
    });
  });

  it("does not require runtime secrets while an immutable production image is building", () => {
    expect(parseServerEnv({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" })).toMatchObject({
      NODE_ENV: "production",
      NEXT_PHASE: "phase-production-build",
    });
  });
});

describe("SMTP server environment validation", () => {
  const smtpEnv = {
    NODE_ENV: "test",
    EMAIL_PROVIDER: "smtp",
    SMTP_USER: "nexion.sender@gmail.com",
    SMTP_PASSWORD: "abcdefghijklmnop",
    EMAIL_FROM: "Kinlume <nexion.sender@gmail.com>",
  } as const;

  it("defaults to Gmail STARTTLS and an eight-second delivery deadline", () => {
    expect(parseServerEnv(smtpEnv)).toMatchObject({
      EMAIL_PROVIDER: "smtp",
      SMTP_HOST: "smtp.gmail.com",
      SMTP_PORT: 587,
      SMTP_TIMEOUT_MS: 8000,
      SMTP_USER: smtpEnv.SMTP_USER,
      SMTP_PASSWORD: smtpEnv.SMTP_PASSWORD,
      EMAIL_FROM: smtpEnv.EMAIL_FROM,
    });
  });

  it("does not require SMTP credentials when using a different email provider", () => {
    const env = parseServerEnv({ NODE_ENV: "test", EMAIL_PROVIDER: "console" });
    expect(env.SMTP_USER).toBeUndefined();
    expect(env.SMTP_PASSWORD).toBeUndefined();
    expect(env.EMAIL_FROM).toBeUndefined();
  });

  it.each(["SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"])("requires %s when SMTP is selected", (field) => {
    for (const value of [undefined, "", "   "]) {
      expect(() => parseServerEnv({ ...smtpEnv, [field]: value })).toThrow(new RegExp(field));
    }
  });

  it("accepts implicit TLS and normalizes hostname and Gmail display spaces", () => {
    expect(parseServerEnv({
      ...smtpEnv,
      SMTP_HOST: " SMTP.GMAIL.COM ",
      SMTP_PORT: "465",
      SMTP_USER: " Nexion.Sender@gmail.com ",
      SMTP_PASSWORD: " abcd efgh ijkl mnop ",
      EMAIL_FROM: '"Kinlume, Team" <nexion.sender@gmail.com>',
    })).toMatchObject({
      SMTP_HOST: "smtp.gmail.com",
      SMTP_PORT: 465,
      SMTP_USER: "Nexion.Sender@gmail.com",
      SMTP_PASSWORD: "abcdefghijklmnop",
    });
  });

  it("does not change another SMTP provider's password whitespace", () => {
    expect(parseServerEnv({
      ...smtpEnv,
      SMTP_HOST: " smtp.mail.example ",
      SMTP_PASSWORD: "  provider passphrase  ! ",
      EMAIL_FROM: "Kinlume <notifications@mail.example>",
    })).toMatchObject({
      SMTP_HOST: "smtp.mail.example",
      SMTP_PASSWORD: "  provider passphrase  ! ",
      EMAIL_FROM: "Kinlume <notifications@mail.example>",
    });
  });

  it.each(["25", "0", "-1", "2525", "587.5", "0x24b", "587\n", "", "true", "NaN"])("rejects unsafe or malformed SMTP port %j", (port) => {
    expect(() => parseServerEnv({ ...smtpEnv, SMTP_PORT: port })).toThrow(/SMTP_PORT/);
  });

  it.each(["0", "999", "8001", "10000", "1000.5", "1e3", "Infinity", "1000\r\n"])("rejects delivery timeout outside the bounded deadline: %j", (timeout) => {
    expect(() => parseServerEnv({ ...smtpEnv, SMTP_TIMEOUT_MS: timeout })).toThrow(/SMTP_TIMEOUT_MS/);
  });

  it.each(["1000", "8000"])("accepts the delivery timeout boundary %s", (timeout) => {
    expect(parseServerEnv({ ...smtpEnv, SMTP_TIMEOUT_MS: timeout }).SMTP_TIMEOUT_MS).toBe(Number(timeout));
  });

  it.each([
    "smtp://smtp.gmail.com", "https://smtp.gmail.com", "user:secret@smtp.gmail.com",
    "smtp.gmail.com:587", "smtp.gmail.com/path", "smtp.gmail.com?query=secret",
    "smtp.gmail.com#fragment", "smtp gmail.com", "-smtp.example", "smtp-.example",
    "smtp..example", "smtp.gmail.com.", "", `${"a".repeat(64)}.example`,
  ])("rejects SMTP host values that are not bounded hostnames: %j", (host) => {
    expect(() => parseServerEnv({ ...smtpEnv, SMTP_HOST: host })).toThrow(/SMTP_HOST/);
  });

  it.each(["account-password", "abcdefghijklmno", "abcdefghijklmnopq", "1234567890123456", "abcd-efgh-ijkl-mnop"])("requires a Gmail app-password shape without reporting its value", (password) => {
    try {
      parseServerEnv({ ...smtpEnv, SMTP_PASSWORD: password });
      expect.fail("Invalid SMTP password was accepted");
    } catch (error) {
      expect(String(error)).toContain("SMTP_PASSWORD");
      expect(String(error)).not.toContain(password);
    }
  });

  it.each(["other@gmail.com", "Kinlume <other@gmail.com>", "noreply@nexion.example"])("rejects a Gmail sender that is not the authenticated mailbox", (sender) => {
    expect(() => parseServerEnv({ ...smtpEnv, EMAIL_FROM: sender })).toThrow(/EMAIL_FROM.*same mailbox.*SMTP_USER/);
  });

  it("accepts the authenticated Gmail mailbox without a display name", () => {
    expect(parseServerEnv({ ...smtpEnv, EMAIL_FROM: smtpEnv.SMTP_USER }).EMAIL_FROM).toBe(smtpEnv.SMTP_USER);
  });

  it.each([
    ["SMTP_HOST", "smtp.gmail.com\r\nsentinel"],
    ["SMTP_USER", "nexion.sender@gmail.com\nsentinel"],
    ["SMTP_PASSWORD", "abcdefghijklmnop\rsentinel"],
    ["SMTP_PASSWORD", "abcd\tefghijklmno"],
    ["SMTP_PASSWORD", "abcdefghijklmnop\u0000sentinel"],
    ["SMTP_PASSWORD", "abcdefghijklmnop\u2028sentinel"],
    ["SMTP_PORT", "587\r\nsentinel"],
    ["SMTP_TIMEOUT_MS", "8000\r\nsentinel"],
    ["EMAIL_FROM", "Kinlume\r\nBcc: sentinel@example.com <nexion.sender@gmail.com>"],
  ])("rejects control characters in %s without exposing input", (field, value) => {
    try {
      parseServerEnv({ ...smtpEnv, [field]: value });
      expect.fail("Invalid SMTP configuration was accepted");
    } catch (error) {
      expect(String(error)).toContain(field);
      expect(String(error)).not.toContain("sentinel");
      expect(String(error)).not.toContain(smtpEnv.SMTP_PASSWORD);
    }
  });

  it.each([
    "Kinlume\r\n <sender@example.com>", "\nsender@example.com", "sender@example.com\n",
    "First <one@example.com> Second <two@example.com>", "one@example.com, Kinlume <two@example.com>",
    "Kinlume; Team <sender@example.com>", '"Kinlume <sender@example.com>',
  ])("rejects injected or multiple sender identities for every provider: %j", (sender) => {
    for (const provider of ["console", "capture", "http", "smtp"]) {
      expect(() => parseServerEnv({ ...smtpEnv, EMAIL_PROVIDER: provider, EMAIL_API_KEY: "fixture-key", EMAIL_FROM: sender })).toThrow(/EMAIL_FROM/);
    }
  });

  it("rejects non-email SMTP usernames", () => {
    expect(() => parseServerEnv({ ...smtpEnv, SMTP_USER: "sender" })).toThrow(/SMTP_USER/);
  });

  it("accepts SMTP as a real production provider without requiring the HTTP API key", () => {
    expect(parseServerEnv({ ...productionEnv, ...smtpEnv, NODE_ENV: productionEnv.NODE_ENV, EMAIL_API_KEY: undefined })).toMatchObject({
      NODE_ENV: "production",
      EMAIL_PROVIDER: "smtp",
      ALLOW_INSECURE_PRODUCTION_PROVIDERS: false,
    });
  });

  it("keeps all other production provider requirements and queue encryption checks", () => {
    const productionSmtp = { ...productionEnv, ...smtpEnv, NODE_ENV: productionEnv.NODE_ENV };
    expect(() => parseServerEnv({ ...productionSmtp, AI_PROVIDER: "mock" })).toThrow(/AI_PROVIDER=mock/);
    expect(() => parseServerEnv({ ...productionSmtp, PAYMENT_PROVIDER: "mock" })).toThrow(/PAYMENT_PROVIDER=mock/);
    expect(() => parseServerEnv({ ...productionSmtp, STORAGE_PROVIDER: "local" })).toThrow(/STORAGE_PROVIDER=local/);
    expect(() => parseServerEnv({ ...productionSmtp, RATE_LIMIT_PROVIDER: "memory" })).toThrow(/RATE_LIMIT_PROVIDER=memory/);
    expect(() => parseServerEnv({ ...productionSmtp, MODERATION_PROVIDER: "deterministic" })).toThrow(/MODERATION_PROVIDER=deterministic/);
    expect(() => parseServerEnv({ ...productionSmtp, EMAIL_QUEUE_ENCRYPTION_KEY: undefined })).toThrow(/EMAIL_QUEUE_ENCRYPTION_KEY/);
  });
});
