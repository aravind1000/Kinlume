import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("Referral tests require a disposable local nexus_test database.");
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("exactly-once referral lifecycle", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let referrals: typeof import("@/server/services/referral-service");
  let auth: typeof import("@/server/services/auth-service");
  let launch: typeof import("@/server/services/launch-access-service");
  let profiles: typeof import("@/server/services/profile-service");
  let connections: typeof import("@/server/services/connection-service");
  const suffix = crypto.randomUUID().slice(0, 10);
  const prefix = `referral-${suffix}-`;
  let next = 0;
  let launchSequence = 0;
  const address = () => `${prefix}${next++}@nexus.test`;
  const hash = (value: string) => createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "referral-integration-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    referrals = await import("@/server/services/referral-service");
    auth = await import("@/server/services/auth-service");
    launch = await import("@/server/services/launch-access-service");
    profiles = await import("@/server/services/profile-service");
    connections = await import("@/server/services/connection-service");
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.launchCohort.updateMany({ where: { name: { startsWith: `Referral ${suffix}` }, closedAt: null }, data: { closedAt: new Date() } });
    const ids = (await prisma.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })).map(({ id }) => id);
    await prisma.conversation.deleteMany({ where: { participants: { some: { userId: { in: ids } } } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
  const register = async (recipientEmail: string, referralCode?: string) => {
    const acceptedAt = new Date();
    const createdAt = new Date(acceptedAt.getTime() - 60_000);
    const cohort = await prisma.launchCohort.create({ data: {
      name: `Referral ${suffix} ${launchSequence++}`,
      capacity: 1,
      startsAt: createdAt,
      endsAt: new Date(acceptedAt.getTime() + 60 * 60_000),
      createdAt,
    } });
    const invitationCode = launch.generateLaunchInvitationCode();
    await prisma.launchInvitation.create({ data: {
      cohortId: cohort.id,
      codeHash: launch.digestLaunchInvitationCode(invitationCode),
      expiresAt: new Date(acceptedAt.getTime() + 60 * 60_000),
      createdAt,
    } });
    return auth.registerUser({
      email: recipientEmail,
      referralCode,
      invitationCode,
      firstName: "Referral",
      lastName: "Member",
      password: "StrongReferral123!",
      adultConfirmed: true,
      termsVersion: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
      privacyVersion: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
    }, { acceptedAt, ipHash: null, userAgentHash: null, evidenceFormatVersion: 1, evidenceKeyVersion: 1 });
  };
  const person = () => prisma.user.create({ data: {
    email: address(), referralCode: `REF-${suffix}-${next}`, emailVerifiedAt: new Date(), onboardingCompleted: true,
    profile: { create: { firstName: "Referral", lastName: "Inviter" } },
    preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } },
  } });
  const onboarding = { goals: [], skills: [], interests: [], needs: [], offers: [], intents: [] };
  const connect = async (senderId: string, receiverId: string) => {
    const request = await connections.createConnectionRequest(senderId, { receiverId, relationshipType: "COLLABORATION", reason: "Compare engineering and product goals." });
    await connections.acceptConnectionRequest(receiverId, request.id);
    return request;
  };
  const createOrderedInvitations = async (inviter: Awaited<ReturnType<typeof person>>, count: number) => {
    const invitations: Array<{ id: string; email: string }> = [];
    for (let index = 0; index < count; index += 1) {
      const recipientEmail = address();
      const timestamp = new Date(Date.UTC(2025, 0, 1, 0, 0, index));
      const invitation = await prisma.referral.create({ data: {
        inviterId: inviter.id,
        code: inviter.referralCode,
        invitedEmailHash: hash(recipientEmail),
        status: "INVITED",
        createdAt: timestamp,
        updatedAt: timestamp,
      } });
      invitations.push({ id: invitation.id, email: recipientEmail });
    }
    return invitations;
  };

  it("claims the matching normalized invitation row and cancels competitors", async () => {
    const inviter = await person(); const competitor = await person(); const recipientEmail = address();
    const invited = await referrals.inviteReferral(inviter.id, ` ${recipientEmail.toUpperCase()} `);
    const losing = await referrals.inviteReferral(competitor.id, recipientEmail);
    const registered = await register(recipientEmail, inviter.referralCode);
    expect(await prisma.referral.findUnique({ where: { id: invited.id } })).toMatchObject({ recipientId: registered.user.id, status: "REGISTERED", registeredAt: expect.any(Date) });
    expect(await prisma.referral.findUnique({ where: { id: losing.id } })).toMatchObject({ recipientId: null, status: "CANCELLED" });
    expect(await prisma.referral.count({ where: { recipientId: registered.user.id } })).toBe(1);
    expect(await prisma.user.findUnique({ where: { id: registered.user.id } })).toMatchObject({ referredById: inviter.id });
  });

  it("creates a direct attribution without claiming a different addressee's invitation", async () => {
    const inviter = await person(); const intended = address();
    const invited = await referrals.inviteReferral(inviter.id, intended);
    const registered = await register(address(), inviter.referralCode);
    expect(await prisma.referral.findUnique({ where: { id: invited.id } })).toMatchObject({ recipientId: null, status: "INVITED", invitedEmailHash: hash(intended) });
    expect(await prisma.referral.findFirst({ where: { recipientId: registered.user.id } })).toMatchObject({ inviterId: inviter.id, status: "REGISTERED" });
  });

  it.each(["unknown", "inactive", "empty"])("rejects a %s code before account creation", async (kind) => {
    const inviter = await person(); const recipientEmail = address();
    if (kind === "inactive") await prisma.user.update({ where: { id: inviter.id }, data: { status: "SUSPENDED" } });
    const code = kind === "unknown" ? "NO-SUCH-CODE" : kind === "empty" ? "" : inviter.referralCode;
    await expect(register(recipientEmail, code)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await prisma.user.count({ where: { email: recipientEmail } })).toBe(0);
  });

  it("cancels pending invitations on registration without a code", async () => {
    const inviter = await person(); const recipientEmail = address();
    const invited = await referrals.inviteReferral(inviter.id, recipientEmail);
    const registered = await register(recipientEmail);
    expect(await prisma.referral.findUnique({ where: { id: invited.id } })).toMatchObject({ status: "CANCELLED", recipientId: null });
    expect(await prisma.referral.count({ where: { recipientId: registered.user.id } })).toBe(0);
  });

  it("replays referral enqueue using the same pending row and immutable email job", async () => {
    const inviter = await person(); const recipientEmail = address();
    const original = await referrals.inviteReferral(inviter.id, recipientEmail);
    await prisma.profile.update({ where: { userId: inviter.id }, data: { firstName: "Renamed inviter" } });
    await expect(referrals.inviteReferral(inviter.id, recipientEmail)).resolves.toEqual(original);
    expect(await prisma.referral.count({ where: { inviterId: inviter.id } })).toBe(1);
    expect(await prisma.emailJob.count({ where: { authorizationType: "REFERRAL", sourceId: original.id } })).toBe(1);
  });

  it("serializes concurrent invites and signups with one attribution", async () => {
    const inviter = await person(); const recipientEmail = address();
    const invited = await Promise.all([referrals.inviteReferral(inviter.id, recipientEmail), referrals.inviteReferral(inviter.id, recipientEmail.toUpperCase())]);
    expect(invited[0]!.id).toBe(invited[1]!.id);
    const results = await Promise.allSettled([register(recipientEmail, inviter.referralCode), register(recipientEmail.toUpperCase(), inviter.referralCode), referrals.inviteReferral(inviter.id, recipientEmail)]);
    expect(results.slice(0, 2).filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const recipient = await prisma.user.findUniqueOrThrow({ where: { email: recipientEmail } });
    expect(await prisma.referral.count({ where: { recipientId: recipient.id } })).toBe(1);
    expect(await prisma.referral.count({ where: { invitedEmailHash: hash(recipientEmail), status: "INVITED" } })).toBe(0);
  });

  it("does not reveal existing-account state in an invitation response or retain a phantom pending row", async () => {
    const inviter = await person(); const existing = await person();
    const response = await referrals.inviteReferral(inviter.id, existing.email);
    expect(response).toEqual({ id: expect.any(String), status: "INVITED" });
    expect(await prisma.referral.findUnique({ where: { id: response.id } })).toMatchObject({ status: "CANCELLED", recipientId: null });
    await expect(referrals.inviteReferral(inviter.id, existing.email)).resolves.toEqual(response);
    expect(await prisma.referral.count({ where: { inviterId: inviter.id, invitedEmailHash: hash(existing.email) } })).toBe(1);
    await prisma.user.delete({ where: { id: existing.id } });
    await expect(referrals.inviteReferral(inviter.id, existing.email)).resolves.toEqual(response);
    expect(await prisma.referral.findUnique({ where: { id: response.id } })).toMatchObject({ status: "INVITED", recipientId: null });
  });

  it("preserves onboarding timestamps and rewards the first accepted connection once", async () => {
    const inviter = await person(); const peer = await person();
    const { user } = await register(address(), inviter.referralCode);
    await profiles.completeOnboarding(user.id, onboarding);
    const onboarded = await prisma.referral.findFirstOrThrow({ where: { recipientId: user.id } });
    await profiles.completeOnboarding(user.id, onboarding);
    expect(await prisma.referral.findUnique({ where: { id: onboarded.id } })).toMatchObject({ status: "ONBOARDED", onboardedAt: onboarded.onboardedAt });
    await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
    const request = await connect(user.id, peer.id);
    const rewarded = await prisma.referral.findUniqueOrThrow({ where: { id: onboarded.id } });
    expect(rewarded).toMatchObject({ status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", activatedAt: expect.any(Date), rewardedAt: expect.any(Date) });
    await connections.acceptConnectionRequest(peer.id, request.id);
    const another = await person(); await connect(user.id, another.id);
    await profiles.completeOnboarding(user.id, onboarding);
    expect(await prisma.referral.findUnique({ where: { id: onboarded.id } })).toEqual(rewarded);
  }, 30_000);

  it("never resurrects cancelled conversion audit history as an invitation", async () => {
    const inviter = await person(); const recipientEmail = address();
    const historical = await prisma.referral.create({ data: { inviterId: inviter.id, code: inviter.referralCode, invitedEmailHash: hash(recipientEmail), status: "CANCELLED", registeredAt: new Date("2025-01-01"), rewardedAt: new Date("2025-01-03"), rewardType: "PRO_TRIAL" } });
    const invitation = await referrals.inviteReferral(inviter.id, recipientEmail);
    expect(invitation.id).not.toBe(historical.id);
    expect(await prisma.referral.findUnique({ where: { id: historical.id } })).toEqual(historical);
    expect(await referrals.getReferralOverview(inviter.id)).toMatchObject({ count: 2, milestones: { invited: 2, registered: 0, onboarded: 0, activated: 0, rewarded: 0 } });
  });

  it("reuses a pending row ahead of an older cancelled invitation", async () => {
    const inviter = await person(); const recipientEmail = address();
    await prisma.referral.create({ data: { inviterId: inviter.id, code: inviter.referralCode, invitedEmailHash: hash(recipientEmail), status: "CANCELLED", createdAt: new Date("2025-01-01") } });
    const pending = await prisma.referral.create({ data: { inviterId: inviter.id, code: inviter.referralCode, invitedEmailHash: hash(recipientEmail), status: "INVITED" } });
    await expect(referrals.inviteReferral(inviter.id, recipientEmail)).resolves.toMatchObject({ id: pending.id });
  });

  it("projects existing and new account outreach identically without leaking cancellation or conversion audit fields", async () => {
    const inviter = await person(); const existing = await person(); const newEmail = address();
    for (const target of [existing.email, newEmail]) {
      const before = await referrals.getReferralOverview(inviter.id);
      const response = await referrals.inviteReferral(inviter.id, target);
      expect(response).toEqual({ id: expect.any(String), status: "INVITED" });
      const after = await referrals.getReferralOverview(inviter.id);
      expect(after.count).toBe(before.count + 1);
      expect(after.milestones.invited).toBe(before.milestones.invited + 1);
      expect(after.recentActivity.find(({ id }) => id === response.id)).toEqual({ id: response.id, createdAt: expect.any(Date), status: "INVITED", rewardType: null, registeredAt: null, onboardedAt: null, activatedAt: null, rewardedAt: null });
      expect(JSON.stringify(after)).not.toContain("CANCELLED");
    }
  });

  it("keeps serialized public count keys stable when an invitation is internally cancelled", async () => {
    const inviter = await person();
    await register(address(), inviter.referralCode);
    const pendingEmail = address();
    await referrals.inviteReferral(inviter.id, pendingEmail);

    const before = JSON.stringify((await referrals.getReferralOverview(inviter.id)).counts);
    expect(before).toBe('{"INVITED":1,"REGISTERED":1}');

    await register(pendingEmail);

    expect(JSON.stringify((await referrals.getReferralOverview(inviter.id)).counts)).toBe(before);
  });

  it("does not reorder an already visible public activity when its invitation is cancelled", async () => {
    const inviter = await person();
    const invitations = await createOrderedInvitations(inviter, 6);
    const expectedIds = invitations.map(({ id }) => id).reverse();
    expect((await referrals.getReferralOverview(inviter.id)).recentActivity.map(({ id }) => id)).toEqual(expectedIds);

    await register(invitations[2]!.email);

    expect((await referrals.getReferralOverview(inviter.id)).recentActivity.map(({ id }) => id)).toEqual(expectedIds);
  });

  it("does not reveal cancellation by pulling an older invitation into the ten-item public boundary", async () => {
    const inviter = await person();
    const invitations = await createOrderedInvitations(inviter, 11);
    const expectedIds = invitations.slice(1).map(({ id }) => id).reverse();
    expect((await referrals.getReferralOverview(inviter.id)).recentActivity.map(({ id }) => id)).toEqual(expectedIds);

    await register(invitations[0]!.email);

    const activityIds = (await referrals.getReferralOverview(inviter.id)).recentActivity.map(({ id }) => id);
    expect(activityIds).toEqual(expectedIds);
    expect(activityIds).not.toContain(invitations[0]!.id);
  });

  it("rewards unrewarded legacy ACTIVE referrals without replacing their activation time", async () => {
    const inviter = await person(); const recipient = await person(); const peer = await person();
    const activatedAt = new Date("2025-01-02T00:00:00Z");
    const row = await prisma.referral.create({ data: { inviterId: inviter.id, recipientId: recipient.id, code: inviter.referralCode, status: "ACTIVE", activatedAt } });
    await connect(recipient.id, peer.id);
    expect(await prisma.referral.findUnique({ where: { id: row.id } })).toMatchObject({ status: "REWARDED", activatedAt, rewardedAt: expect.any(Date), rewardType: "EXTRA_DISCOVERIES" });
  }, 30_000);

  it("returns cumulative milestones, grouped rewards, and ten privacy-safe activities", async () => {
    const inviter = await person(); const now = new Date();
    await prisma.referral.createMany({ data: [
      ...Array.from({ length: 12 }, () => ({ inviterId: inviter.id, code: inviter.referralCode, status: "INVITED" as const, invitedEmailHash: hash(address()) })),
      { inviterId: inviter.id, code: inviter.referralCode, status: "REGISTERED", registeredAt: now },
      { inviterId: inviter.id, code: inviter.referralCode, status: "ONBOARDED", onboardedAt: now },
      { inviterId: inviter.id, code: inviter.referralCode, status: "ACTIVE", activatedAt: now },
      ...Array.from({ length: 2 }, () => ({ inviterId: inviter.id, code: inviter.referralCode, status: "REWARDED" as const, rewardedAt: now, rewardType: "EXTRA_DISCOVERIES" as const })),
    ] });
    const cancelledEmail = address();
    const cancelled = await referrals.inviteReferral(inviter.id, cancelledEmail);
    // Use a real no-code registration so the RED suite works before the enum exists.
    await register(cancelledEmail);
    const overview = await referrals.getReferralOverview(inviter.id);
    expect(overview).toMatchObject({ count: 18, milestones: { invited: 18, registered: 5, onboarded: 4, activated: 3, rewarded: 2 }, rewards: [{ type: "EXTRA_DISCOVERIES", count: 2 }] });
    const dto = overview as unknown as { recentActivity: Array<Record<string, unknown>> };
    expect(dto.recentActivity).toHaveLength(10);
    for (const item of dto.recentActivity) expect(Object.keys(item).sort()).toEqual(["id", "status", "rewardType", "createdAt", "registeredAt", "onboardedAt", "activatedAt", "rewardedAt"].sort());
    expect(JSON.stringify(overview)).not.toMatch(/invitedEmailHash|recipientId|@nexus.test|password|moderation/);
    expect(await prisma.referral.findUnique({ where: { id: cancelled.id } })).toMatchObject({ status: "CANCELLED" });
  });
});
