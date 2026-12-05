import { describe, expect, it } from "vitest";
import {
  digestLaunchInvitationCode,
  generateLaunchInvitationCode,
  hashLaunchInvitationEmail,
  hashLegalEvidence,
  isCurrentLegalAcceptance,
  INVALID_LAUNCH_INVITATION_MESSAGE,
} from "@/server/services/launch-access-service";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

describe("launch access cryptographic boundaries", () => {
  it("creates at least 192 random bits as base64url and persists only a digest", () => {
    const first = generateLaunchInvitationCode();
    const second = generateLaunchInvitationCode();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(second).not.toBe(first);
    expect(digestLaunchInvitationCode(first)).toMatch(/^[a-f0-9]{64}$/);
    expect(digestLaunchInvitationCode(first)).not.toContain(first);
  });

  it("separates email binding and legal evidence domains", () => {
    const secret = "dedicated-test-secret-with-more-than-32-characters";
    const email = hashLaunchInvitationEmail("member@example.com", secret);
    const userAgent = hashLegalEvidence("user-agent", "member@example.com", secret);
    const ip = hashLegalEvidence("ip", "member@example.com", secret);
    expect(email).toMatch(/^[a-f0-9]{64}$/);
    expect(userAgent).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set([email, userAgent, ip]).size).toBe(3);
  });

  it("uses one indistinguishable invitation failure message", () => {
    expect(INVALID_LAUNCH_INVITATION_MESSAGE).toBe("Registration is unavailable or this invitation cannot be used");
  });
});

describe("current legal acceptance", () => {
  const acceptances = Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
    documentVersion: {
      kind: document.kind,
      version: document.version,
      contentHash: document.contentHash,
      effectiveAt: new Date(document.effectiveAt),
    },
  }));

  it("requires adult evidence plus both exact current documents", () => {
    expect(isCurrentLegalAcceptance({ adultEligibilityConfirmedAt: new Date(), legalAcceptances: acceptances })).toBe(true);
    expect(isCurrentLegalAcceptance({ adultEligibilityConfirmedAt: null, legalAcceptances: acceptances })).toBe(false);
    expect(isCurrentLegalAcceptance({ adultEligibilityConfirmedAt: new Date(), legalAcceptances: acceptances.slice(0, 1) })).toBe(false);
    expect(isCurrentLegalAcceptance({
      adultEligibilityConfirmedAt: new Date(),
      legalAcceptances: acceptances.map((acceptance, index) => index ? acceptance : {
        documentVersion: { ...acceptance.documentVersion, contentHash: "0".repeat(64) },
      }),
    })).toBe(false);
  });
});
