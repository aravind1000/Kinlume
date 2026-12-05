import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { getEnv, parseEmailQueueKeyConfiguration } from "@/lib/config/env";

export const EMAIL_QUEUE_CRYPTO_VERSION = 1 as const;

export type EmailQueueKeyring = Readonly<{
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
}>;

export type EmailQueueCryptoContext = Readonly<{
  purpose: "job-payload" | "dispatch-rendered-message";
  recordId: string;
  idempotencyKey: string;
  templateKey: string;
  templateVersion: number;
  cryptoVersion: number;
}>;

export type EncryptedEmailQueuePayload = Readonly<{
  cryptoVersion: number;
  keyId: string;
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
}>;

export type EmailQueueCryptoErrorCode =
  | "CONFIG_INVALID"
  | "UNKNOWN_KEY_ID"
  | "INVALID_ENVELOPE"
  | "AUTHENTICATION_FAILED";

export class EmailQueueCryptoError extends Error {
  constructor(
    readonly code: EmailQueueCryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EmailQueueCryptoError";
  }
}

const contextSchema = z.object({
  purpose: z.enum(["job-payload", "dispatch-rendered-message"]),
  recordId: z.string().min(1).max(200),
  idempotencyKey: z.string().min(1).max(300),
  templateKey: z.string().min(1).max(100),
  templateVersion: z.number().int().positive(),
  cryptoVersion: z.number().int().positive(),
}).strict();

function invalidEnvelope(): EmailQueueCryptoError {
  return new EmailQueueCryptoError("INVALID_ENVELOPE", "Encrypted email queue data is invalid");
}

function authenticationFailed(): EmailQueueCryptoError {
  return new EmailQueueCryptoError("AUTHENTICATION_FAILED", "Encrypted email queue data could not be authenticated");
}

function validateContext(input: EmailQueueCryptoContext): EmailQueueCryptoContext {
  const parsed = contextSchema.safeParse(input);
  if (!parsed.success) throw invalidEnvelope();
  return parsed.data;
}

function lengthPrefixed(parts: readonly string[]): Buffer {
  const encoded = parts.map((part) => Buffer.from(part, "utf8"));
  const chunks: Buffer[] = [];
  for (const part of encoded) {
    const length = Buffer.allocUnsafe(4);
    length.writeUInt32BE(part.length);
    chunks.push(length, part);
  }
  return Buffer.concat(chunks);
}

function associatedData(context: EmailQueueCryptoContext, keyId: string): Buffer {
  return lengthPrefixed([
    "nexion-email-queue-aad",
    String(context.cryptoVersion),
    context.purpose,
    context.recordId,
    context.idempotencyKey,
    keyId,
    context.templateKey,
    String(context.templateVersion),
  ]);
}

function bytes(value: unknown, expectedLength?: number): Buffer {
  if (!(value instanceof Uint8Array)) throw invalidEnvelope();
  const output = Buffer.from(value);
  if (expectedLength !== undefined && output.length !== expectedLength) throw invalidEnvelope();
  return output;
}

export function getEmailQueueKeyring(): EmailQueueKeyring {
  let parsed: ReturnType<typeof parseEmailQueueKeyConfiguration>;
  try {
    const env = getEnv();
    parsed = parseEmailQueueKeyConfiguration({
      activeKeyId: env.EMAIL_QUEUE_KEY_ID,
      activeKey: env.EMAIL_QUEUE_ENCRYPTION_KEY,
      decryptionKeys: env.EMAIL_QUEUE_DECRYPTION_KEYS,
    });
  } catch (error) {
    if (error instanceof EmailQueueCryptoError) throw error;
    throw new EmailQueueCryptoError("CONFIG_INVALID", "Email queue encryption configuration is invalid");
  }
  if (!parsed.activeKeyId || !parsed.keys.has(parsed.activeKeyId)) {
    throw new EmailQueueCryptoError("CONFIG_INVALID", "Email queue encryption configuration is invalid");
  }
  return {
    activeKeyId: parsed.activeKeyId,
    keys: new Map([...parsed.keys].map(([keyId, key]) => [keyId, Buffer.from(key)])),
  };
}

export function encryptEmailQueuePayload(
  keyring: EmailQueueKeyring,
  inputContext: EmailQueueCryptoContext,
  envelope: unknown,
): EncryptedEmailQueuePayload {
  const context = validateContext(inputContext);
  if (context.cryptoVersion !== EMAIL_QUEUE_CRYPTO_VERSION) throw invalidEnvelope();
  const key = keyring.keys.get(keyring.activeKeyId);
  if (!key || key.length !== 32) {
    throw new EmailQueueCryptoError("CONFIG_INVALID", "Email queue encryption configuration is invalid");
  }
  let plaintext: Buffer;
  try {
    const serialized = JSON.stringify(envelope);
    if (serialized === undefined) throw new Error("not JSON");
    plaintext = Buffer.from(serialized, "utf8");
  } catch {
    throw invalidEnvelope();
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(associatedData(context, keyring.activeKeyId));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    cryptoVersion: EMAIL_QUEUE_CRYPTO_VERSION,
    keyId: keyring.activeKeyId,
    ciphertext,
    nonce,
    authTag: cipher.getAuthTag(),
  };
}

export function decryptEmailQueuePayload(
  keyring: EmailQueueKeyring,
  inputContext: EmailQueueCryptoContext,
  encrypted: EncryptedEmailQueuePayload,
): unknown {
  const context = validateContext(inputContext);
  if (!encrypted || typeof encrypted !== "object" || typeof encrypted.keyId !== "string") throw invalidEnvelope();
  if (encrypted.cryptoVersion !== context.cryptoVersion || encrypted.cryptoVersion !== EMAIL_QUEUE_CRYPTO_VERSION) {
    throw authenticationFailed();
  }
  const key = keyring.keys.get(encrypted.keyId);
  if (!key) throw new EmailQueueCryptoError("UNKNOWN_KEY_ID", "Encrypted email queue data uses an unavailable key");
  if (key.length !== 32) throw new EmailQueueCryptoError("CONFIG_INVALID", "Email queue encryption configuration is invalid");
  const ciphertext = bytes(encrypted.ciphertext);
  const nonce = bytes(encrypted.nonce, 12);
  const authTag = bytes(encrypted.authTag, 16);
  if (ciphertext.length === 0) throw invalidEnvelope();

  let plaintext: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(associatedData(context, encrypted.keyId));
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw authenticationFailed();
  }
  try {
    return JSON.parse(plaintext.toString("utf8")) as unknown;
  } catch {
    throw invalidEnvelope();
  }
}
