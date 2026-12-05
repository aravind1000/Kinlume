const database = vi.hoisted(() => ({
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  cohortCreate: vi.fn(),
  cohortFindMany: vi.fn(),
  cohortFindUnique: vi.fn(),
  cohortUpdate: vi.fn(),
  invitationCreate: vi.fn(),
  invitationFindMany: vi.fn(),
  invitationFindUnique: vi.fn(),
  invitationUpdate: vi.fn(),
  preliminaryInvitation: vi.fn(),
  auditCreate: vi.fn(),
  elevationCheck: vi.fn(),
}));

const transactionClient = {
  $queryRaw: database.queryRaw,
  launchCohort: {
    create: database.cohortCreate,
    findUnique: database.cohortFindUnique,
    update: database.cohortUpdate,
  },
  launchInvitation: {
    create: database.invitationCreate,
    findUnique: database.invitationFindUnique,
    update: database.invitationUpdate,
  },
  auditLog: { create: database.auditCreate },
};

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $transaction: database.transaction,
    launchCohort: { findMany: database.cohortFindMany },
    launchInvitation: {
      findMany: database.invitationFindMany,
      findUnique: database.preliminaryInvitation,
    },
  },
}));

vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({
    REGISTRATION_MODE: "invitation-only",
    LAUNCH_INVITATION_HMAC_SECRET: "launch-invitation-test-key-with-32-characters",
    LEGAL_EVIDENCE_HMAC_SECRET: "legal-evidence-test-key-with-32-characters",
  }),
}));
vi.mock("@/server/services/admin-elevation-service", () => ({
  lockAndRequireAdminElevation: database.elevationCheck,
}));

import {
  closeLaunchCohort,
  createLaunchCohort,
  createLaunchInvitation,
  digestLaunchInvitationCode,
  listLaunchCohorts,
  listLaunchInvitations,
  revokeLaunchInvitation,
} from "@/server/services/launch-access-service";
import {
  closeLaunchCohortSchema,
  createLaunchCohortSchema,
  createLaunchInvitationSchema,
  revokeLaunchInvitationSchema,
} from "@/lib/validation/launch-access";

const now = new Date("2026-09-29T12:00:00.000Z");
const credential = {
  tokenHash: "a".repeat(64),
  sessionId: "session-admin-1",
  userId: "admin-1",
  role: "ADMIN" as const,
  requiredScope: "LAUNCH_ACCESS_WRITE" as const,
};

function cohortRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cohort-1",
    name: "Founding cohort",
    capacity: 50,
    usedCount: 4,
    startsAt: new Date("2026-09-29T00:00:00.000Z"),
    endsAt: new Date("2026-10-29T00:00:00.000Z"),
    closedAt: null,
    createdAt: new Date("2026-09-28T00:00:00.000Z"),
    updatedAt: new Date("2026-09-29T00:00:00.000Z"),
    ...overrides,
  };
}

function invitationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "invitation-1",
    cohortId: "cohort-1",
    codeHash: "a".repeat(64),
    emailHash: "b".repeat(64),
    emailHashKeyVersion: 1,
    expiresAt: new Date("2026-10-10T00:00:00.000Z"),
    revokedAt: null,
    maxUses: 2,
    usedCount: 0,
    createdAt: new Date("2026-09-29T12:00:00.000Z"),
    updatedAt: new Date("2026-09-29T12:00:00.000Z"),
    cohort: cohortRow(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  database.elevationCheck.mockResolvedValue(undefined);
  database.transaction.mockImplementation(async (operation: (tx: typeof transactionClient) => unknown) => operation(transactionClient));
});

describe("launch admin validation", () => {
  it("accepts bounded cohort and invitation inputs and rejects invalid windows or counts", () => {
    expect(createLaunchCohortSchema.parse({
      name: " Founding cohort ",
      capacity: 50,
      startsAt: "2026-09-29T00:00:00.000Z",
      endsAt: "2026-10-29T00:00:00.000Z",
    })).toEqual({
      name: "Founding cohort",
      capacity: 50,
      startsAt: "2026-09-29T00:00:00.000Z",
      endsAt: "2026-10-29T00:00:00.000Z",
    });
    expect(createLaunchCohortSchema.safeParse({
      name: "Invalid",
      capacity: 0,
      startsAt: "2026-10-29T00:00:00.000Z",
      endsAt: "2026-09-29T00:00:00.000Z",
    }).success).toBe(false);
    expect(createLaunchInvitationSchema.parse({
      cohortId: "cohort-1",
      email: " Bound@Example.COM ",
      expiresAt: "2026-10-10T00:00:00.000Z",
    })).toEqual({
      cohortId: "cohort-1",
      email: "bound@example.com",
      expiresAt: "2026-10-10T00:00:00.000Z",
      maxUses: 1,
    });
    expect(createLaunchInvitationSchema.safeParse({ cohortId: "cohort-1", maxUses: 0 }).success).toBe(false);
    expect(closeLaunchCohortSchema.safeParse({ cohortId: "" }).success).toBe(false);
    expect(revokeLaunchInvitationSchema.safeParse({ invitationId: "" }).success).toBe(false);
  });
});

describe("launch cohort administration", () => {
  it("creates and audits a redacted cohort in one transaction", async () => {
    database.cohortCreate.mockResolvedValue(cohortRow());
    database.auditCreate.mockResolvedValue({ id: "audit-1" });

    const result = await createLaunchCohort(credential, {
      name: "Founding cohort",
      capacity: 50,
      startsAt: "2026-09-29T00:00:00.000Z",
      endsAt: "2026-10-29T00:00:00.000Z",
    }, now);

    expect(result).toEqual({
      id: "cohort-1",
      name: "Founding cohort",
      capacity: 50,
      usedCount: 4,
      startsAt: new Date("2026-09-29T00:00:00.000Z"),
      endsAt: new Date("2026-10-29T00:00:00.000Z"),
      closedAt: null,
      createdAt: new Date("2026-09-28T00:00:00.000Z"),
      status: "ACTIVE",
    });
    expect(database.auditCreate).toHaveBeenCalledWith({ data: {
      actorId: "admin-1",
      action: "LAUNCH_COHORT_CREATED",
      entityType: "LaunchCohort",
      entityId: "cohort-1",
      metadata: {
        name: "Founding cohort",
        capacity: 50,
        startsAt: "2026-09-29T00:00:00.000Z",
        endsAt: "2026-10-29T00:00:00.000Z",
      },
    } });
    expect(database.transaction).toHaveBeenCalledOnce();
    expect(database.elevationCheck).toHaveBeenCalledWith(transactionClient, credential);
  });

  it("lists only the explicit cohort projection", async () => {
    database.cohortFindMany.mockResolvedValue([cohortRow({ internal: "private" })]);
    const [result] = await listLaunchCohorts(25, now);
    expect(Object.keys(result!).sort()).toEqual([
      "capacity", "closedAt", "createdAt", "endsAt", "id", "name", "startsAt", "status", "usedCount",
    ]);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("takes the cohort lock before closing and writes the audit beside the update", async () => {
    database.queryRaw.mockResolvedValue([{ id: "cohort-1" }]);
    database.cohortFindUnique.mockResolvedValue(cohortRow());
    database.cohortUpdate.mockResolvedValue(cohortRow({ closedAt: now }));
    database.auditCreate.mockResolvedValue({ id: "audit-2" });

    const result = await closeLaunchCohort(credential, "cohort-1", now);

    expect(result.status).toBe("CLOSED");
    expect(database.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(database.cohortUpdate.mock.invocationCallOrder[0]!);
    expect(database.auditCreate).toHaveBeenCalledWith({ data: {
      actorId: "admin-1",
      action: "LAUNCH_COHORT_CLOSED",
      entityType: "LaunchCohort",
      entityId: "cohort-1",
      metadata: { closedAt: now.toISOString() },
    } });
  });
});

describe("launch invitation administration", () => {
  it("stores only digests, returns plaintext once, and keeps audit metadata redacted", async () => {
    database.queryRaw.mockResolvedValue([{ id: "cohort-1" }]);
    database.cohortFindUnique.mockResolvedValue(cohortRow());
    database.invitationCreate.mockResolvedValue(invitationRow());
    database.auditCreate.mockResolvedValue({ id: "audit-3" });

    const result = await createLaunchInvitation(credential, {
      cohortId: "cohort-1",
      email: "bound@example.com",
      expiresAt: "2026-10-10T00:00:00.000Z",
      maxUses: 2,
    }, now);

    expect(result.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const createData = database.invitationCreate.mock.calls[0]![0].data;
    expect(createData.codeHash).toBe(digestLaunchInvitationCode(result.code));
    expect(createData.emailHash).toMatch(/^[a-f0-9]{64}$/);
    expect(createData.emailHash).not.toContain("bound@example.com");
    expect(createData.emailHashKeyVersion).toBe(1);
    expect(Object.keys(result.invitation).sort()).toEqual([
      "cohortId", "createdAt", "emailBound", "expiresAt", "id", "maxUses", "revokedAt", "status", "usedCount",
    ]);
    expect(result.invitation.emailBound).toBe(true);

    const auditCall = database.auditCreate.mock.calls[0]![0];
    expect(auditCall).toEqual({ data: {
      actorId: "admin-1",
      action: "LAUNCH_INVITATION_CREATED",
      entityType: "LaunchInvitation",
      entityId: "invitation-1",
      metadata: {
        cohortId: "cohort-1",
        emailBound: true,
        expiresAt: "2026-10-10T00:00:00.000Z",
        maxUses: 2,
      },
    } });
    const serializedAudit = JSON.stringify(auditCall);
    expect(serializedAudit).not.toContain(result.code);
    expect(serializedAudit).not.toContain(createData.codeHash);
    expect(serializedAudit).not.toContain(createData.emailHash);
    expect(serializedAudit).not.toContain("bound@example.com");
  });

  it("lists a strict redacted invitation projection even if persistence returns secret fields", async () => {
    database.invitationFindMany.mockResolvedValue([invitationRow({ plaintext: "never-return-this" })]);
    const [result] = await listLaunchInvitations("cohort-1", 25, now);
    expect(Object.keys(result!).sort()).toEqual([
      "cohortId", "createdAt", "emailBound", "expiresAt", "id", "maxUses", "revokedAt", "status", "usedCount",
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("codeHash");
    expect(serialized).not.toContain("emailHash");
    expect(serialized).not.toContain("never-return-this");
  });

  it("locks cohort before invitation when revoking and audits no bearer material", async () => {
    database.preliminaryInvitation.mockResolvedValue({ id: "invitation-1", cohortId: "cohort-1" });
    database.queryRaw
      .mockResolvedValueOnce([{ id: "cohort-1" }])
      .mockResolvedValueOnce([{ id: "invitation-1" }]);
    database.invitationFindUnique.mockResolvedValue(invitationRow());
    database.invitationUpdate.mockResolvedValue(invitationRow({ revokedAt: now }));
    database.auditCreate.mockResolvedValue({ id: "audit-4" });

    const result = await revokeLaunchInvitation(credential, "invitation-1", now);

    expect(result.status).toBe("REVOKED");
    const sql = database.queryRaw.mock.calls.map(([query]) => Array.from(query.strings as readonly string[]).join("?"));
    expect(sql[0]).toContain('FROM "LaunchCohort"');
    expect(sql[1]).toContain('FROM "LaunchInvitation"');
    expect(database.auditCreate).toHaveBeenCalledWith({ data: {
      actorId: "admin-1",
      action: "LAUNCH_INVITATION_REVOKED",
      entityType: "LaunchInvitation",
      entityId: "invitation-1",
      metadata: { cohortId: "cohort-1", revokedAt: now.toISOString() },
    } });
  });
});
