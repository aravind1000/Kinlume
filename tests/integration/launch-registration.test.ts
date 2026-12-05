import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const emailProvider = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/server/providers/email", () => ({ getEmailProvider: () => ({ send: emailProvider.send }) }));

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("Launch registration integration tests require the disposable local nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("launch registration and legal acceptance", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let auth: typeof import("@/server/services/auth-service");
  let launch: typeof import("@/server/services/launch-access-service");
  let resetEnvForTests: typeof import("@/lib/config/env").resetEnvForTests;
  const originalRegistrationMode = process.env.REGISTRATION_MODE;
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const prefix = `launch-${suffix}`;
  let sequence = 0;

  type InvitationOptions = {
    capacity?: number;
    cohortUsedCount?: number;
    startsAt?: Date;
    endsAt?: Date | null;
    closedAt?: Date | null;
    maxUses?: number;
    invitationUsedCount?: number;
    expiresAt?: Date | null;
    revokedAt?: Date | null;
    emailBoundTo?: string;
  };

  const setRegistrationMode = (mode: "open" | "invitation-only" | "closed") => {
    process.env.REGISTRATION_MODE = mode;
    resetEnvForTests();
  };

  const address = (label = "member") => `${prefix}-${label}-${sequence++}@nexus.test`;
  const legalEvidence = (acceptedAt = new Date()) => ({
    acceptedAt,
    ipHash: null,
    userAgentHash: null,
    evidenceFormatVersion: 1,
    evidenceKeyVersion: 1,
  });

  const register = (email: string, invitationCode?: string, extra: { referralCode?: string } = {}, acceptedAt = new Date()) => auth.registerUser({
    email,
    password: "LaunchRegistration123!",
    firstName: "Launch",
    lastName: "Member",
    invitationCode,
    ...extra,
    adultConfirmed: true,
    termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
    privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
  }, legalEvidence(acceptedAt));

  const createInvitation = async (options: InvitationOptions = {}) => {
    const now = new Date();
    const createdAt = new Date(now.getTime() - 2 * 60 * 60_000);
    const cohort = await prisma.launchCohort.create({
      data: {
        name: `${prefix}-cohort-${sequence++}`,
        capacity: options.capacity ?? 1,
        usedCount: options.cohortUsedCount ?? 0,
        startsAt: options.startsAt ?? new Date(now.getTime() - 60_000),
        endsAt: options.endsAt === undefined ? new Date(now.getTime() + 60 * 60_000) : options.endsAt,
        closedAt: options.closedAt ?? null,
        createdAt,
      },
    });
    const code = launch.generateLaunchInvitationCode();
    const invitation = await prisma.launchInvitation.create({
      data: {
        cohortId: cohort.id,
        codeHash: launch.digestLaunchInvitationCode(code),
        emailHash: options.emailBoundTo ? launch.hashLaunchInvitationEmail(options.emailBoundTo) : null,
        emailHashKeyVersion: options.emailBoundTo ? launch.LAUNCH_INVITATION_EMAIL_KEY_VERSION : null,
        expiresAt: options.expiresAt === undefined ? new Date(now.getTime() + 60 * 60_000) : options.expiresAt,
        revokedAt: options.revokedAt ?? null,
        maxUses: options.maxUses ?? 1,
        usedCount: options.invitationUsedCount ?? 0,
        createdAt,
      },
    });
    return { code, cohort, invitation };
  };

  const rejectionEnvelope = async (operation: Promise<unknown>) => {
    const result = await operation.then(
      () => null,
      (error: unknown) => error as { status?: unknown; code?: unknown; message?: unknown },
    );
    expect(result).not.toBeNull();
    return { status: result?.status, code: result?.code, message: result?.message };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "launch-registration-integration-secret-123456";
    ({ resetEnvForTests } = await import("@/lib/config/env"));
    resetEnvForTests();
    ({ prisma } = await import("@/lib/db/prisma"));
    auth = await import("@/server/services/auth-service");
    launch = await import("@/server/services/launch-access-service");
  }, 30_000);

  beforeEach(() => {
    setRegistrationMode("invitation-only");
    emailProvider.send.mockReset().mockResolvedValue({ messageId: `${prefix}-delivery` });
  });

  afterEach(() => {
    setRegistrationMode("invitation-only");
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.launchCohort.updateMany({
      where: { name: { startsWith: prefix }, closedAt: null },
      data: { closedAt: new Date() },
    });
    const users = await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await prisma.user.deleteMany({ where: { id: { in: users.map(({ id }) => id) } } });
    if (originalRegistrationMode === undefined) delete process.env.REGISTRATION_MODE;
    else process.env.REGISTRATION_MODE = originalRegistrationMode;
    resetEnvForTests();
    await prisma.$disconnect();
  }, 30_000);

  it("returns one exact public envelope for every unavailable invitation class", async () => {
    const now = new Date();
    const validEmail = address("classification");
    const revoked = await createInvitation({ revokedAt: now });
    const expired = await createInvitation({ expiresAt: new Date(now.getTime() - 60_000) });
    const invitationExhausted = await createInvitation({ invitationUsedCount: 1 });
    const cohortExhausted = await createInvitation({ cohortUsedCount: 1 });
    const futureCohort = await createInvitation({ startsAt: new Date(now.getTime() + 60_000), endsAt: new Date(now.getTime() + 120_000) });
    const endedCohort = await createInvitation({ startsAt: new Date(now.getTime() - 120_000), endsAt: new Date(now.getTime() - 60_000) });
    const closedCohort = await createInvitation({ closedAt: now });
    const emailMismatch = await createInvitation({ emailBoundTo: address("intended") });

    const attempts = [
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: launch.generateLaunchInvitationCode(), normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: revoked.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: expired.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: invitationExhausted.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: cohortExhausted.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: futureCohort.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: endedCohort.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: closedCohort.code, normalizedEmail: validEmail })),
      () => prisma.$transaction((tx) => launch.enforceRegistrationAdmission(tx, { invitationCode: emailMismatch.code, normalizedEmail: validEmail })),
    ];

    const envelopes = [];
    for (const attempt of attempts) envelopes.push(await rejectionEnvelope(attempt()));
    expect(new Set(envelopes.map((envelope) => JSON.stringify(envelope)))).toEqual(new Set([
      JSON.stringify({ status: 400, code: "BAD_REQUEST", message: launch.INVALID_LAUNCH_INVITATION_MESSAGE }),
    ]));
  });

  it("keeps open registration independent of invites and makes closed mode absolute", async () => {
    const openEmail = address("open");
    const unused = await createInvitation();
    setRegistrationMode("open");
    const created = await register(openEmail, "deliberately-not-a-valid-invitation");
    expect(created.user.email).toBe(openEmail);
    expect(await prisma.launchInvitationRedemption.count({ where: { userId: created.user.id } })).toBe(0);
    expect(await prisma.launchInvitation.findUnique({ where: { id: unused.invitation.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchCohort.findUnique({ where: { id: unused.cohort.id } })).toMatchObject({ usedCount: 0 });

    const closedEmail = address("closed");
    const valid = await createInvitation();
    setRegistrationMode("closed");
    await expect(register(closedEmail, valid.code)).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: launch.INVALID_LAUNCH_INVITATION_MESSAGE,
    });
    expect(await prisma.user.count({ where: { email: closedEmail } })).toBe(0);
    expect(await prisma.launchInvitation.findUnique({ where: { id: valid.invitation.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchCohort.findUnique({ where: { id: valid.cohort.id } })).toMatchObject({ usedCount: 0 });
  }, 30_000);

  it("uses a fresh database clock after invitation locks instead of stale legal evidence for expiry", async () => {
    const staleEvidenceAt = new Date(Date.now() - 10 * 60_000);
    const expiredInvitation = await createInvitation({
      expiresAt: new Date(Date.now() - 2_000),
    });
    const endedCohort = await createInvitation({
      startsAt: new Date(Date.now() - 60 * 60_000),
      endsAt: new Date(Date.now() - 2_000),
      expiresAt: new Date(Date.now() + 60 * 60_000),
    });

    for (const [label, fixture] of [
      ["expired-invitation", expiredInvitation],
      ["ended-cohort", endedCohort],
    ] as const) {
      const email = address(label);
      await expect(register(email, fixture.code, {}, staleEvidenceAt)).rejects.toMatchObject({
        status: 400,
        code: "BAD_REQUEST",
        message: launch.INVALID_LAUNCH_INVITATION_MESSAGE,
      });
      expect(await prisma.user.count({ where: { email } })).toBe(0);
      expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 0 });
      expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 0 });
    }
  }, 30_000);

  it("treats the persisted database expiry instant as an exclusive admission boundary", async () => {
    const clock = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
    const boundary = clock[0]!.now;
    const staleEvidenceAt = new Date(boundary.getTime() - 60_000);
    const expiredInvitation = await createInvitation({ expiresAt: boundary });
    const endedCohort = await createInvitation({
      startsAt: new Date(boundary.getTime() - 60 * 60_000),
      endsAt: boundary,
      expiresAt: new Date(boundary.getTime() + 60 * 60_000),
    });

    for (const [label, fixture] of [
      ["invitation-boundary", expiredInvitation],
      ["cohort-boundary", endedCohort],
    ] as const) {
      const email = address(label);
      await expect(register(email, fixture.code, {}, staleEvidenceAt)).rejects.toMatchObject({
        status: 400,
        code: "BAD_REQUEST",
        message: launch.INVALID_LAUNCH_INVITATION_MESSAGE,
      });
      expect(await prisma.user.count({ where: { email } })).toBe(0);
      expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 0 });
      expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 0 });
    }
  }, 30_000);

  it("allows ledger attribution to clear only through user deletion and never moves a used invitation", async () => {
    const now = new Date();
    const ledgerUser = await prisma.user.create({ data: {
      email: address("ledger-owner"),
      referralCode: `LEDGER-${suffix}-${sequence++}`,
    } });
    const document = await prisma.legalDocumentVersion.findFirstOrThrow({
      where: { kind: "TERMS", version: CURRENT_LEGAL_DOCUMENTS.TERMS.version },
      select: { id: true, effectiveAt: true },
    });
    const sourceCohort = await prisma.launchCohort.create({ data: {
      name: `${prefix}-ledger-source-${sequence++}`,
      capacity: 3,
      usedCount: 1,
      startsAt: new Date(now.getTime() - 60_000),
    } });
    const destinationCohort = await prisma.launchCohort.create({ data: {
      name: `${prefix}-ledger-destination-${sequence++}`,
      capacity: 3,
      startsAt: new Date(now.getTime() - 60_000),
    } });
    const invitation = await prisma.launchInvitation.create({ data: {
      cohortId: sourceCohort.id,
      codeHash: launch.digestLaunchInvitationCode(`${prefix}-ledger-${sequence++}`),
      maxUses: 3,
      usedCount: 1,
    } });
    const acceptance = await prisma.legalAcceptance.create({ data: {
      userId: ledgerUser.id,
      documentVersionId: document.id,
      acceptedAt: new Date(Math.max(now.getTime(), document.effectiveAt.getTime())),
      evidenceFormatVersion: 1,
      evidenceKeyVersion: 1,
    } });
    const redemption = await prisma.launchInvitationRedemption.create({ data: {
      invitationId: invitation.id,
      cohortId: sourceCohort.id,
      userId: ledgerUser.id,
      consumedAt: now,
    } });

    await expect(prisma.legalAcceptance.update({
      where: { id: acceptance.id },
      data: { userId: null },
    })).rejects.toThrow(/LegalAcceptance rows are immutable/);
    await expect(prisma.launchInvitationRedemption.update({
      where: { id: redemption.id },
      data: { userId: null },
    })).rejects.toThrow(/LaunchInvitationRedemption rows are immutable/);

    // The used counter is itself sufficient evidence that reassignment is no
    // longer safe, even if a damaged import omitted a redemption row.
    const usedWithoutRedemption = await prisma.launchInvitation.create({ data: {
      cohortId: sourceCohort.id,
      codeHash: launch.digestLaunchInvitationCode(`${prefix}-used-no-ledger-${sequence++}`),
      maxUses: 3,
      usedCount: 1,
    } });
    await expect(prisma.launchInvitation.update({
      where: { id: usedWithoutRedemption.id },
      data: { cohortId: destinationCohort.id },
    })).rejects.toThrow(/used launch invitation cohort is immutable/);

    await prisma.user.delete({ where: { id: ledgerUser.id } });
    expect(await prisma.legalAcceptance.findUniqueOrThrow({ where: { id: acceptance.id } })).toMatchObject({ userId: null });
    expect(await prisma.launchInvitationRedemption.findUniqueOrThrow({ where: { id: redemption.id } })).toMatchObject({ userId: null });
  }, 30_000);

  it("atomically creates adult and legal evidence with one immutable redemption", async () => {
    const memberEmail = address("success");
    const fixture = await createInvitation({ emailBoundTo: memberEmail });
    const acceptedAt = new Date(Date.now() - 10 * 60_000);
    const result = await register(memberEmail, fixture.code, {}, acceptedAt);

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: result.user.id },
      include: { legalAcceptances: { include: { documentVersion: true } } },
    });
    expect(user.adultEligibilityConfirmedAt).toEqual(acceptedAt);
    expect(user.legalAcceptances).toHaveLength(2);
    expect(user.legalAcceptances.map(({ documentVersion }) => ({
      kind: documentVersion.kind,
      version: documentVersion.version,
      contentHash: documentVersion.contentHash,
    }))).toEqual(expect.arrayContaining(Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
      kind: document.kind,
      version: document.version,
      contentHash: document.contentHash,
    }))));
    const redemption = await prisma.launchInvitationRedemption.findUniqueOrThrow({ where: { userId: user.id } });
    expect(redemption).toMatchObject({
      invitationId: fixture.invitation.id,
      cohortId: fixture.cohort.id,
    });
    expect(redemption.consumedAt.getTime()).toBeGreaterThan(acceptedAt.getTime());
    expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 1 });
    expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 1 });
  }, 30_000);

  it("rolls invitation, user, legal, and redemption state back for an invalid referral", async () => {
    const memberEmail = address("bad-referral");
    const fixture = await createInvitation();
    const acceptanceCount = await prisma.legalAcceptance.count();
    const redemptionCount = await prisma.launchInvitationRedemption.count();

    await expect(register(memberEmail, fixture.code, { referralCode: "NO-SUCH-REFERRAL" })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "Referral code is invalid or unavailable",
    });
    expect(await prisma.user.count({ where: { email: memberEmail } })).toBe(0);
    expect(await prisma.legalAcceptance.count()).toBe(acceptanceCount);
    expect(await prisma.launchInvitationRedemption.count()).toBe(redemptionCount);
    expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 0 });
  }, 30_000);

  it("keeps launch admission independent from referrals and never consumes for a duplicate account", async () => {
    const inviter = await prisma.user.create({ data: {
      email: address("referral-owner"),
      referralCode: `LAUNCH-REF-${suffix}-${sequence++}`,
      profile: { create: { firstName: "Launch", lastName: "Referrer" } },
      preference: { create: {} },
      notificationSetting: { create: {} },
    } });
    const referralOnlyEmail = address("referral-only");
    await expect(register(referralOnlyEmail, undefined, { referralCode: inviter.referralCode })).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: launch.INVALID_LAUNCH_INVITATION_MESSAGE,
    });
    expect(await prisma.user.count({ where: { email: referralOnlyEmail } })).toBe(0);
    expect(await prisma.referral.count({ where: { recipient: { email: referralOnlyEmail } } })).toBe(0);

    const duplicateEmail = address("duplicate");
    const firstAdmission = await createInvitation();
    await register(duplicateEmail, firstAdmission.code);
    const unusedAdmission = await createInvitation();
    await expect(register(duplicateEmail.toUpperCase(), unusedAdmission.code)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });
    expect(await prisma.launchInvitation.findUnique({ where: { id: unusedAdmission.invitation.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchCohort.findUnique({ where: { id: unusedAdmission.cohort.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchInvitationRedemption.count({ where: { user: { email: duplicateEmail } } })).toBe(1);
  }, 30_000);

  it("rolls every registration write back when a downstream analytics insert fails", async () => {
    const memberEmail = address("downstream");
    const fixture = await createInvitation();
    const acceptanceCount = await prisma.legalAcceptance.count();
    const redemptionCount = await prisma.launchInvitationRedemption.count();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION "test_launch_registration_fail_analytics"()
      RETURNS TRIGGER AS $$
      BEGIN
        RAISE EXCEPTION 'forced launch registration downstream failure';
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "test_launch_registration_fail_analytics"
      BEFORE INSERT ON "AnalyticsEvent"
      FOR EACH ROW EXECUTE FUNCTION "test_launch_registration_fail_analytics"()
    `);
    try {
      await expect(register(memberEmail, fixture.code)).rejects.toThrow("forced launch registration downstream failure");
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "test_launch_registration_fail_analytics" ON "AnalyticsEvent"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "test_launch_registration_fail_analytics"()');
    }
    expect(await prisma.user.count({ where: { email: memberEmail } })).toBe(0);
    expect(await prisma.legalAcceptance.count()).toBe(acceptanceCount);
    expect(await prisma.launchInvitationRedemption.count()).toBe(redemptionCount);
    expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 0 });
    expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 0 });
  }, 30_000);

  it("admits exactly one concurrent user through an invitation's final use", async () => {
    const fixture = await createInvitation({ capacity: 2, maxUses: 1 });
    const firstEmail = address("final-invite-a");
    const secondEmail = address("final-invite-b");
    const outcomes = await Promise.allSettled([
      register(firstEmail, fixture.code),
      register(secondEmail, fixture.code),
    ]);
    expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(({ status }) => status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: { status: 400, code: "BAD_REQUEST", message: launch.INVALID_LAUNCH_INVITATION_MESSAGE },
    });
    expect(await prisma.user.count({ where: { email: { in: [firstEmail, secondEmail] } } })).toBe(1);
    expect(await prisma.launchInvitationRedemption.count({ where: { invitationId: fixture.invitation.id } })).toBe(1);
    expect(await prisma.launchInvitation.findUnique({ where: { id: fixture.invitation.id } })).toMatchObject({ usedCount: 1 });
    expect(await prisma.launchCohort.findUnique({ where: { id: fixture.cohort.id } })).toMatchObject({ usedCount: 1 });
  }, 60_000);

  it("admits one of two invitations competing for the cohort's final slot", async () => {
    const now = new Date();
    const createdAt = new Date(now.getTime() - 60_000);
    const cohort = await prisma.launchCohort.create({ data: {
      name: `${prefix}-cohort-final-slot-${sequence++}`,
      capacity: 1,
      startsAt: createdAt,
      endsAt: new Date(now.getTime() + 60 * 60_000),
      createdAt,
    } });
    const codes = [launch.generateLaunchInvitationCode(), launch.generateLaunchInvitationCode()];
    const invitations = await Promise.all(codes.map((code) => prisma.launchInvitation.create({ data: {
      cohortId: cohort.id,
      codeHash: launch.digestLaunchInvitationCode(code),
      expiresAt: new Date(now.getTime() + 60 * 60_000),
      createdAt,
    } })));
    const firstEmail = address("final-cohort-a");
    const secondEmail = address("final-cohort-b");
    const outcomes = await Promise.allSettled([
      register(firstEmail, codes[0]),
      register(secondEmail, codes[1]),
    ]);
    expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === "rejected")).toHaveLength(1);
    expect(await prisma.user.count({ where: { email: { in: [firstEmail, secondEmail] } } })).toBe(1);
    expect(await prisma.launchInvitationRedemption.count({ where: { cohortId: cohort.id } })).toBe(1);
    expect((await prisma.launchInvitation.aggregate({ where: { id: { in: invitations.map(({ id }) => id) } }, _sum: { usedCount: true } }))._sum.usedCount).toBe(1);
    expect(await prisma.launchCohort.findUnique({ where: { id: cohort.id } })).toMatchObject({ usedCount: 1 });
  }, 60_000);

  it("records concurrent legacy acceptance once and preserves the original evidence time", async () => {
    const memberEmail = address("legacy");
    const legacy = await prisma.user.create({ data: {
      email: memberEmail,
      referralCode: `LEGACY-${suffix}-${sequence++}`,
      profile: { create: { firstName: "Legacy", lastName: "Member" } },
      preference: { create: {} },
      notificationSetting: { create: {} },
    } });
    const acceptedAt = new Date();
    await expect(Promise.all([
      launch.acceptCurrentLegalDocuments(legacy.id, legalEvidence(acceptedAt)),
      launch.acceptCurrentLegalDocuments(legacy.id, legalEvidence(acceptedAt)),
    ])).resolves.toHaveLength(2);
    await launch.acceptCurrentLegalDocuments(legacy.id, legalEvidence(new Date(acceptedAt.getTime() + 60_000)));

    const accepted = await prisma.user.findUniqueOrThrow({
      where: { id: legacy.id },
      include: { legalAcceptances: true },
    });
    expect(accepted.adultEligibilityConfirmedAt).toEqual(acceptedAt);
    expect(accepted.legalAcceptances).toHaveLength(2);
    expect(accepted.legalAcceptances.every((acceptance) => acceptance.acceptedAt.getTime() === acceptedAt.getTime())).toBe(true);
  }, 30_000);

  it("returns only availability and current legal metadata from registration status", async () => {
    await createInvitation();
    const status = await launch.getRegistrationStatus();
    expect(status).toEqual({
      mode: "invitation-only",
      registrationAvailable: true,
      invitationRequired: true,
      legalDocuments: {
        terms: {
          version: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
          effectiveAt: CURRENT_LEGAL_DOCUMENTS.TERMS.effectiveAt,
        },
        privacy: {
          version: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
          effectiveAt: CURRENT_LEGAL_DOCUMENTS.PRIVACY.effectiveAt,
        },
      },
    });
    expect(JSON.stringify(status)).not.toMatch(/code|hash|email|count|capacity|maxUses|invitationId|cohortId/i);
  });

  it("finds exact invitation availability beyond the first 100 matching rows", async () => {
    const queryNow = new Date("2100-01-01T12:00:00.000Z");
    const activeCohorts = await prisma.launchCohort.findMany({
      where: {
        closedAt: null,
        startsAt: { lte: queryNow },
        OR: [{ endsAt: null }, { endsAt: { gt: queryNow } }],
      },
      select: { id: true },
    });
    await prisma.launchCohort.updateMany({
      where: { id: { in: activeCohorts.map(({ id }) => id) } },
      data: { closedAt: new Date(queryNow.getTime() - 1) },
    });

    try {
      const cohort = await prisma.launchCohort.create({
        data: {
          name: `${prefix}-availability-${sequence++}`,
          capacity: 3,
          usedCount: 2,
          startsAt: new Date(queryNow.getTime() - 60_000),
          endsAt: null,
        },
      });
      await prisma.launchInvitation.createMany({
        data: Array.from({ length: 100 }, (_, index) => ({
          cohortId: cohort.id,
          codeHash: launch.digestLaunchInvitationCode(`${prefix}-exhausted-${index}`),
          maxUses: 1,
          usedCount: 1,
          expiresAt: null,
        })),
      });
      expect((await launch.getRegistrationStatus(queryNow)).registrationAvailable).toBe(false);

      const availableCodeHash = launch.digestLaunchInvitationCode(`${prefix}-available-101`);
      await prisma.launchInvitation.create({
        data: {
          cohortId: cohort.id,
          codeHash: availableCodeHash,
          maxUses: 3,
          usedCount: 2,
          expiresAt: null,
        },
      });
      expect(await launch.getRegistrationStatus(queryNow)).toMatchObject({
        mode: "invitation-only",
        registrationAvailable: true,
      });
    } finally {
      await prisma.launchCohort.updateMany({
        where: { id: { in: activeCohorts.map(({ id }) => id) } },
        data: { closedAt: null },
      });
    }
  }, 30_000);
});
