import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ModerationEvidencePurpose, ModerationSubjectType } from "@prisma/client";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";

export const MODERATION_EVIDENCE_CRYPTO_VERSION = 1;
const MAX_EVIDENCE_BYTES = 65_536;

export type ModerationEvidenceKeyring = Readonly<{
  activeKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
}>;

type EvidenceBinding = Readonly<{
  evidenceId: string;
  subjectType: ModerationSubjectType;
  subjectId: string;
  purpose: ModerationEvidencePurpose;
}>;

type EvidenceEnvelope = Readonly<{
  cryptoVersion: number;
  keyId: string;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  authTag: Uint8Array;
}>;

const evidenceSchema = z.object({
  content: z.string().max(MAX_EVIDENCE_BYTES),
  context: z.string().max(4_000).optional(),
}).strict();

function assertBinding(binding: EvidenceBinding): void {
  if (
    !binding.evidenceId || binding.evidenceId.length > 191
    || !binding.subjectId || binding.subjectId.length > 191
    || !/^[A-Z0-9_]+$/.test(binding.subjectType)
    || !/^[A-Z]+$/.test(binding.purpose)
  ) throw new Error("Moderation evidence binding is invalid");
}

function aad(binding: EvidenceBinding, version: number, keyId: string): Buffer {
  assertBinding(binding);
  return Buffer.from(JSON.stringify({
    format: "nexion-moderation-evidence",
    version,
    keyId,
    evidenceId: binding.evidenceId,
    subjectType: binding.subjectType,
    subjectId: binding.subjectId,
    purpose: binding.purpose,
  }), "utf8");
}

export function getModerationEvidenceKeyring(): ModerationEvidenceKeyring {
  const secret = getEnv().AUTH_SECRET;
  const key = createHash("sha256").update("nexion:moderation-evidence:key:v1\0", "utf8").update(secret, "utf8").digest();
  return { activeKeyId: "auth-secret-v1", keys: new Map([["auth-secret-v1", key]]) };
}

export function encryptModerationEvidence(
  keyring: ModerationEvidenceKeyring,
  binding: EvidenceBinding,
  rawEvidence: unknown,
): EvidenceEnvelope {
  const parsed = evidenceSchema.safeParse(rawEvidence);
  if (!parsed.success) throw new Error("Moderation evidence is invalid or exceeds its size limit");
  const plaintext = Buffer.from(JSON.stringify(parsed.data), "utf8");
  if (plaintext.length < 1 || plaintext.length > MAX_EVIDENCE_BYTES) throw new Error("Moderation evidence is invalid or exceeds its size limit");
  const key = keyring.keys.get(keyring.activeKeyId);
  if (!key || key.length !== 32) throw new Error("Moderation evidence encryption key is unavailable");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad(binding, MODERATION_EVIDENCE_CRYPTO_VERSION, keyring.activeKeyId));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    cryptoVersion: MODERATION_EVIDENCE_CRYPTO_VERSION,
    keyId: keyring.activeKeyId,
    ciphertext,
    nonce,
    authTag: cipher.getAuthTag(),
  };
}

export function decryptModerationEvidence(
  keyring: ModerationEvidenceKeyring,
  binding: EvidenceBinding & EvidenceEnvelope,
): z.infer<typeof evidenceSchema> {
  const key = keyring.keys.get(binding.keyId);
  if (!key || key.length !== 32) throw new Error("Moderation evidence key is unavailable");
  if (
    binding.cryptoVersion !== MODERATION_EVIDENCE_CRYPTO_VERSION
    || binding.nonce.byteLength !== 12
    || binding.authTag.byteLength !== 16
    || binding.ciphertext.byteLength < 1
    || binding.ciphertext.byteLength > MAX_EVIDENCE_BYTES
  ) throw new Error("Moderation evidence envelope is invalid");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, binding.nonce, { authTagLength: 16 });
    decipher.setAAD(aad(binding, binding.cryptoVersion, binding.keyId));
    decipher.setAuthTag(Buffer.from(binding.authTag));
    const plaintext = Buffer.concat([decipher.update(binding.ciphertext), decipher.final()]);
    return evidenceSchema.parse(JSON.parse(plaintext.toString("utf8")) as unknown);
  } catch {
    throw new Error("Moderation evidence could not be decrypted");
  }
}
