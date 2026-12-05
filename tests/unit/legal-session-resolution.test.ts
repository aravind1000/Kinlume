const database = vi.hoisted(() => ({
  findSession: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    session: {
      findUnique: database.findSession,
    },
  },
}));

vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({
    AUTH_SECRET: "test-auth-secret-that-is-at-least-32-characters",
    NODE_ENV: "test",
  }),
}));

import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import { TERMS_2026_09_29 } from "@/lib/legal/terms-2026-09-29";
import { PRIVACY_2026_09_29 } from "@/lib/legal/privacy-2026-09-29";
import { createSessionToken, resolveSessionToken } from "@/lib/auth/session";

type PersistedLegalAcceptance = {
  documentVersion: {
    kind: "TERMS" | "PRIVACY";
    version: string;
    contentHash: string;
    effectiveAt: Date;
  };
};

type PersistedSession = {
  expires: Date;
  user: {
    id: string;
    role: "USER";
    status: "ACTIVE";
    emailVerifiedAt: Date | null;
    onboardingCompleted: boolean;
    adultEligibilityConfirmedAt: Date | null;
    legalAcceptances: PersistedLegalAcceptance[];
  };
};

function currentAcceptance(kind: "TERMS" | "PRIVACY"): PersistedLegalAcceptance {
  const document = CURRENT_LEGAL_DOCUMENTS[kind];
  return {
    documentVersion: {
      kind: document.kind,
      version: document.version,
      contentHash: document.contentHash,
      effectiveAt: new Date(document.effectiveAt),
    },
  };
}

function persistedSession(): PersistedSession {
  return {
    expires: new Date(Date.now() + 60_000),
    user: {
      id: "member-1",
      role: "USER" as const,
      status: "ACTIVE" as const,
      emailVerifiedAt: new Date("2026-09-29T10:00:00.000Z"),
      onboardingCompleted: true,
      adultEligibilityConfirmedAt: new Date("2026-09-29T09:00:00.000Z"),
      legalAcceptances: [currentAcceptance("TERMS"), currentAcceptance("PRIVACY")],
    },
  };
}

beforeEach(() => {
  database.findSession.mockReset();
});

it("derives current adult and legal state from persistence without a legal JWT claim", async () => {
  const token = await createSessionToken({
    userId: "member-1",
    role: "USER",
    emailVerified: false,
    onboardingCompleted: false,
  });
  database.findSession.mockResolvedValue(persistedSession());

  await expect(resolveSessionToken(token)).resolves.toEqual({
    userId: "member-1",
    role: "USER",
    legalAcceptanceCurrent: true,
    emailVerified: true,
    onboardingCompleted: true,
  });
});

it("keeps an adult with only one current document acceptance gated", async () => {
  const token = await createSessionToken({
    userId: "member-1",
    role: "USER",
    emailVerified: true,
    onboardingCompleted: true,
  });
  const persisted = persistedSession();
  persisted.user.legalAcceptances = [currentAcceptance("TERMS")];
  database.findSession.mockResolvedValue(persisted);

  await expect(resolveSessionToken(token)).resolves.toMatchObject({ legalAcceptanceCurrent: false });
});

it("keeps both document acceptances gated until adult eligibility is confirmed", async () => {
  const token = await createSessionToken({
    userId: "member-1",
    role: "USER",
    emailVerified: true,
    onboardingCompleted: true,
  });
  const persisted = persistedSession();
  persisted.user.adultEligibilityConfirmedAt = null;
  database.findSession.mockResolvedValue(persisted);

  await expect(resolveSessionToken(token)).resolves.toMatchObject({ legalAcceptanceCurrent: false });
});

it("fails closed when a stored legal identity drifts from the immutable catalog", async () => {
  const token = await createSessionToken({
    userId: "member-1",
    role: "USER",
    emailVerified: true,
    onboardingCompleted: true,
  });
  const persisted = persistedSession();
  persisted.user.legalAcceptances[1]!.documentVersion.contentHash = "0".repeat(64);
  database.findSession.mockResolvedValue(persisted);

  await expect(resolveSessionToken(token)).resolves.toMatchObject({ legalAcceptanceCurrent: false });
});

it("gates the same active token immediately when its persisted acceptance is no longer current", async () => {
  const token = await createSessionToken({
    userId: "member-1",
    role: "USER",
    emailVerified: true,
    onboardingCompleted: true,
  });
  const stale = persistedSession();
  stale.user.legalAcceptances[0]!.documentVersion.version = "2026-01-01";
  database.findSession
    .mockResolvedValueOnce(persistedSession())
    .mockResolvedValueOnce(stale);

  await expect(resolveSessionToken(token)).resolves.toMatchObject({ legalAcceptanceCurrent: true });
  await expect(resolveSessionToken(token)).resolves.toMatchObject({ legalAcceptanceCurrent: false });
});

it("preserves the signed-in identity while requiring explicit acceptance of the rebranded legal versions", async () => {
  const token = await createSessionToken({
    userId: "member-1", role: "USER", emailVerified: true, onboardingCompleted: true,
  });
  const historical = persistedSession();
  historical.user.legalAcceptances = [TERMS_2026_09_29, PRIVACY_2026_09_29].map((document) => ({
    documentVersion: {
      kind: document.kind, version: document.version, contentHash: document.contentHash,
      effectiveAt: new Date(document.effectiveAt),
    },
  }));
  const accepted = persistedSession();
  accepted.user.legalAcceptances = [...historical.user.legalAcceptances, ...accepted.user.legalAcceptances];
  database.findSession.mockResolvedValueOnce(historical).mockResolvedValueOnce(accepted);

  await expect(resolveSessionToken(token)).resolves.toMatchObject({
    userId: "member-1", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: false,
  });
  await expect(resolveSessionToken(token)).resolves.toMatchObject({
    userId: "member-1", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true,
  });
  expect(historical.user.legalAcceptances.map(({ documentVersion }) => documentVersion.version)).toEqual(["2026-09-29", "2026-09-29"]);
});
