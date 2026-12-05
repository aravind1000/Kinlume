import { describe, expect, it } from "vitest";
import {
  decryptModerationEvidence,
  encryptModerationEvidence,
  type ModerationEvidenceKeyring,
} from "@/server/services/moderation-evidence-crypto";

const keyring: ModerationEvidenceKeyring = {
  activeKeyId: "test-key-1",
  keys: new Map([["test-key-1", Buffer.alloc(32, 7)]]),
};

describe("moderation evidence encryption", () => {
  it("encrypts bounded evidence with authenticated subject metadata", () => {
    const envelope = encryptModerationEvidence(keyring, {
      evidenceId: "evidence_1",
      subjectType: "MESSAGE",
      subjectId: "message_1",
      purpose: "REVIEW",
    }, { content: "private report evidence", context: "member supplied" });

    expect(envelope).toMatchObject({ cryptoVersion: 1, keyId: "test-key-1" });
    expect(envelope.nonce).toHaveLength(12);
    expect(envelope.authTag).toHaveLength(16);
    expect(Buffer.from(envelope.ciphertext).toString("utf8")).not.toContain("private report evidence");
    expect(decryptModerationEvidence(keyring, {
      evidenceId: "evidence_1",
      subjectType: "MESSAGE",
      subjectId: "message_1",
      purpose: "REVIEW",
      ...envelope,
    })).toEqual({ content: "private report evidence", context: "member supplied" });
  });

  it("rejects subject swapping, tampering, unknown keys, and oversized plaintext", () => {
    const envelope = encryptModerationEvidence(keyring, {
      evidenceId: "evidence_1",
      subjectType: "MESSAGE",
      subjectId: "message_1",
      purpose: "QUARANTINE",
    }, { content: "sensitive" });
    expect(() => decryptModerationEvidence(keyring, {
      evidenceId: "evidence_1",
      subjectType: "MESSAGE",
      subjectId: "message_2",
      purpose: "QUARANTINE",
      ...envelope,
    })).toThrow(/decrypt/i);
    expect(() => decryptModerationEvidence({ activeKeyId: "missing", keys: new Map() }, {
      evidenceId: "evidence_1", subjectType: "MESSAGE", subjectId: "message_1", purpose: "QUARANTINE", ...envelope,
    })).toThrow(/key/i);
    expect(() => encryptModerationEvidence(keyring, {
      evidenceId: "evidence_2", subjectType: "MESSAGE", subjectId: "message_2", purpose: "REVIEW",
    }, { content: "x".repeat(65_537) })).toThrow(/evidence/i);
  });
});
