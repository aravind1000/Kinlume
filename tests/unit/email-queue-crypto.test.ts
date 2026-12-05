import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";
import {
  EmailQueueCryptoError,
  decryptEmailQueuePayload,
  encryptEmailQueuePayload,
  getEmailQueueKeyring,
  type EmailQueueCryptoContext,
} from "@/server/services/email-queue-crypto";

const ACTIVE_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const RETIRED_KEY = "ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA=";
const NEXT_KEY = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU=";

function useKeys(activeKeyId = "active-2026", activeKey = ACTIVE_KEY, retired = "{}") {
  vi.stubEnv("EMAIL_QUEUE_KEY_ID", activeKeyId);
  vi.stubEnv("EMAIL_QUEUE_ENCRYPTION_KEY", activeKey);
  vi.stubEnv("EMAIL_QUEUE_DECRYPTION_KEYS", retired);
  resetEnvForTests();
  return getEmailQueueKeyring();
}

function context(overrides: Partial<EmailQueueCryptoContext> = {}): EmailQueueCryptoContext {
  return {
    purpose: "job-payload",
    recordId: "job-018f1f9d",
    idempotencyKey: "verification:token-1:user-1",
    templateKey: "EMAIL_VERIFICATION",
    templateVersion: 1,
    cryptoVersion: 1,
    ...overrides,
  };
}

describe("email queue encryption", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvForTests();
  });

  it("encrypts with a fresh 96-bit nonce and authenticates a strict queue context", () => {
    const keyring = useKeys();
    const envelope = { recipient: "private@example.com", templateData: { token: "private-token-value" } };
    const first = encryptEmailQueuePayload(keyring, context(), envelope);
    const second = encryptEmailQueuePayload(keyring, context(), envelope);

    expect(first).toMatchObject({ cryptoVersion: 1, keyId: "active-2026" });
    expect(first.nonce).toHaveLength(12);
    expect(first.authTag).toHaveLength(16);
    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(decryptEmailQueuePayload(keyring, context(), first)).toEqual(envelope);

    const persisted = Buffer.concat([first.ciphertext, first.nonce, first.authTag]).toString("utf8");
    expect(persisted).not.toContain("private@example.com");
    expect(persisted).not.toContain("private-token-value");
  });

  it("decrypts retired-key work after the active key rotates", () => {
    const oldKeyring = useKeys("retired-2025", RETIRED_KEY);
    const encrypted = encryptEmailQueuePayload(oldKeyring, context(), { recipient: "member@example.com", templateData: { token: "token" } });

    const rotated = useKeys("active-2026", NEXT_KEY, JSON.stringify({ "retired-2025": RETIRED_KEY }));
    expect(decryptEmailQueuePayload(rotated, context(), encrypted)).toEqual({ recipient: "member@example.com", templateData: { token: "token" } });
  });

  it.each([
    ["purpose", { purpose: "dispatch-rendered-message" }],
    ["record ID", { recordId: "job-other" }],
    ["idempotency key", { idempotencyKey: "verification:other" }],
    ["template key", { templateKey: "PASSWORD_RESET" }],
    ["template version", { templateVersion: 2 }],
    ["crypto version", { cryptoVersion: 2 }],
  ] as const)("rejects an authenticated payload when the %s is swapped", (_label, replacement) => {
    const keyring = useKeys();
    const encrypted = encryptEmailQueuePayload(keyring, context(), { recipient: "member@example.com" });
    expect(() => decryptEmailQueuePayload(keyring, context(replacement), encrypted)).toThrowError(
      expect.objectContaining({ code: "AUTHENTICATION_FAILED" }),
    );
  });

  it.each(["ciphertext", "nonce", "authTag"] as const)("rejects %s tampering without exposing cryptographic details", (field) => {
    const keyring = useKeys();
    const encrypted = encryptEmailQueuePayload(keyring, context(), { recipient: "member@example.com" });
    const altered = Buffer.from(encrypted[field]);
    altered[0] = (altered[0] ?? 0) ^ 1;
    expect(() => decryptEmailQueuePayload(keyring, context(), { ...encrypted, [field]: altered })).toThrowError(
      expect.objectContaining({ code: "AUTHENTICATION_FAILED", message: "Encrypted email queue data could not be authenticated" }),
    );
  });

  it("fails closed for an unknown key identifier", () => {
    const keyring = useKeys();
    const encrypted = encryptEmailQueuePayload(keyring, context(), { recipient: "member@example.com" });
    expect(() => decryptEmailQueuePayload(keyring, context(), { ...encrypted, keyId: "removed-key" })).toThrowError(
      expect.objectContaining({ code: "UNKNOWN_KEY_ID" }),
    );
  });

  it.each([
    ["unpadded base64", "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY", "{}"],
    ["wrong decoded length", "c2hvcnQ=", "{}"],
    ["active ID repeated as retired", ACTIVE_KEY, JSON.stringify({ "active-2026": RETIRED_KEY })],
    ["duplicate key material", ACTIVE_KEY, JSON.stringify({ retired: ACTIVE_KEY })],
    ["duplicate JSON key IDs", ACTIVE_KEY, `{"retired":"${RETIRED_KEY}","retired":"${NEXT_KEY}"}`],
    ["unterminated keyring JSON", ACTIVE_KEY, "{"],
  ])("rejects %s keyring configuration", (_label, activeKey, retired) => {
    vi.stubEnv("EMAIL_QUEUE_KEY_ID", "active-2026");
    vi.stubEnv("EMAIL_QUEUE_ENCRYPTION_KEY", activeKey);
    vi.stubEnv("EMAIL_QUEUE_DECRYPTION_KEYS", retired);
    resetEnvForTests();
    expect(() => getEmailQueueKeyring()).toThrow(/Invalid server environment|email queue encryption/i);
  });

  it("uses a sanitized typed error shape", () => {
    const error = new EmailQueueCryptoError("INVALID_ENVELOPE", "Encrypted email queue data is invalid");
    expect(error).toMatchObject({ name: "EmailQueueCryptoError", code: "INVALID_ENVELOPE", message: "Encrypted email queue data is invalid" });
    expect(JSON.stringify(error)).not.toContain(ACTIVE_KEY);
  });
});
