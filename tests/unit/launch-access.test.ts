import { describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import { legalAcceptanceSchema, registerSchema } from "@/lib/validation/auth";
import { parseServerEnv } from "@/lib/config/env";

const currentEvidence = {
  adultConfirmed: true as const,
  termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
  privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
};

const validRegistration = {
  email: "member@example.com",
  password: "StrongPassword123!",
  firstName: "New",
  lastName: "Member",
  ...currentEvidence,
};

describe("launch registration validation", () => {
  it("requires explicit adult confirmation and both exact current legal versions", () => {
    expect(registerSchema.parse(validRegistration)).toMatchObject(currentEvidence);
    expect(legalAcceptanceSchema.parse(currentEvidence)).toEqual(currentEvidence);

    for (const invalid of [
      { ...validRegistration, adultConfirmed: false },
      { ...validRegistration, adultConfirmed: undefined, accepted: true },
      { ...validRegistration, termsVersion: "previous" },
      { ...validRegistration, privacyVersion: "future" },
    ]) {
      expect(registerSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("keeps launch invitation and referral attribution independent", () => {
    const parsed = registerSchema.parse({
      ...validRegistration,
      invitationCode: "A".repeat(43),
      referralCode: "REFERRER-1",
    });
    expect(parsed.invitationCode).toBe("A".repeat(43));
    expect(parsed.referralCode).toBe("REFERRER-1");
    expect(registerSchema.safeParse({ ...validRegistration, invitationCode: "short" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...validRegistration, invitationCode: "A".repeat(42) + "+" }).success).toBe(false);
  });
});

describe("launch registration environment", () => {
  const productionBase = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://nexus:password@database.internal:5432/nexus",
    AUTH_SECRET: "G7vR2mQ9xL4kT8pC6nW3sJ5yH1dF0zUaB9eK2rMx",
    NEXTAUTH_URL: "https://nexion.example",
    NEXT_PUBLIC_APP_URL: "https://nexion.example",
    TRUST_PROXY_MODE: "single",
    OBSERVABILITY_PROVIDER: "otlp",
    OBSERVABILITY_OTLP_ENDPOINT: "https://collector.example",
    ALLOW_INSECURE_PRODUCTION_PROVIDERS: "true",
    REGISTRATION_MODE: "invitation-only",
    LAUNCH_INVITATION_HMAC_SECRET: "launch-email-binding-key-with-at-least-32-characters",
    LEGAL_EVIDENCE_HMAC_SECRET: "legal-evidence-key-with-at-least-32-characters",
    EMAIL_QUEUE_KEY_ID: "launch-test-key",
    EMAIL_QUEUE_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
  } as const;

  it("defaults local development to open registration", () => {
    expect(parseServerEnv({ NODE_ENV: "development" }).REGISTRATION_MODE).toBe("open");
  });

  it("requires a non-public registration mode and dedicated hashing keys at public production runtime", () => {
    expect(parseServerEnv(productionBase)).toMatchObject({ REGISTRATION_MODE: "invitation-only" });
    expect(() => parseServerEnv({ ...productionBase, REGISTRATION_MODE: "open" })).toThrow(/REGISTRATION_MODE.*invitation-only/i);
    expect(parseServerEnv({ ...productionBase, REGISTRATION_MODE: "closed" })).toMatchObject({ REGISTRATION_MODE: "closed" });
    expect(() => parseServerEnv({ ...productionBase, LAUNCH_INVITATION_HMAC_SECRET: "" })).toThrow(/LAUNCH_INVITATION_HMAC_SECRET/);
    expect(() => parseServerEnv({ ...productionBase, LEGAL_EVIDENCE_HMAC_SECRET: "" })).toThrow(/LEGAL_EVIDENCE_HMAC_SECRET/);
  });

  it("does not require runtime launch secrets while building an immutable image", () => {
    expect(parseServerEnv({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" })).toMatchObject({
      REGISTRATION_MODE: "open",
    });
  });
});
