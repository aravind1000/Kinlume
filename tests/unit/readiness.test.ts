import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  execute: vi.fn(),
  transaction: vi.fn(),
  rateLimitProvider: "memory" as "memory" | "database",
  registrationMode: "open" as "open" | "invitation-only" | "closed" | "invalid",
  nodeEnv: "test" as "development" | "test" | "production",
  allowInsecureProductionProviders: false,
  publicAppUrl: "https://nexion.example",
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({
    NODE_ENV: mocks.nodeEnv,
    RATE_LIMIT_PROVIDER: mocks.rateLimitProvider,
    REGISTRATION_MODE: mocks.registrationMode,
    ALLOW_INSECURE_PRODUCTION_PROVIDERS: mocks.allowInsecureProductionProviders,
    NEXT_PUBLIC_APP_URL: mocks.publicAppUrl,
  }),
}));

import { RELEASE_SCHEMA_MANIFEST, RELEASE_SCHEMA_VERSION, REQUIRED_DATABASE_MIGRATIONS } from "@/lib/db/migration-manifest";
import { RELEASE_DATABASE_OBJECTS } from "@/lib/db/release-constraints";
import { EXPECTED_RELEASE_PLAN_CATALOG } from "@/lib/db/release-schema";
import { checkReadiness } from "@/lib/health/readiness";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

function appliedMigrations() {
  return RELEASE_SCHEMA_MANIFEST.migrations.map(({ name, sha256 }, index) => ({
    id: `migration-${index}`,
    migrationName: name,
    checksum: sha256,
    startedAt: new Date("2026-09-30T00:00:00.000Z"),
    finishedAt: new Date("2026-09-30T00:00:01.000Z"),
    rolledBackAt: null,
    appliedStepsCount: 1,
  }));
}

type LegalRow = { kind: string; version: string; contentHash: string; effectiveAt: Date };

function legalRows(): LegalRow[] {
  return Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
    kind: document.kind,
    version: document.version,
    contentHash: document.contentHash,
    effectiveAt: new Date(document.effectiveAt),
  }));
}

function planRows() {
  return EXPECTED_RELEASE_PLAN_CATALOG.map((plan) => ({ ...plan }));
}

function successfulQueries(documents: LegalRow[] = legalRows()) {
  mocks.query
    .mockResolvedValueOnce([{ connected: 1 }])
    .mockResolvedValueOnce(appliedMigrations())
    .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
    .mockResolvedValueOnce(documents)
    .mockResolvedValueOnce(planRows());
}

function queryText(callIndex: number): string {
  const strings = mocks.query.mock.calls[callIndex]?.[0] as TemplateStringsArray | undefined;
  return strings ? Array.from(strings).join("?").replace(/\s+/g, " ").trim() : "";
}

const READY = {
  ready: true,
  releaseVersion: RELEASE_SCHEMA_VERSION,
  checks: {
    database: "up",
    migrations: "current",
    schema: "current",
    catalogs: "current",
    configuration: "valid",
  },
} as const;

describe("release schema readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockReset();
    mocks.execute.mockReset().mockResolvedValue(0);
    mocks.rateLimitProvider = "memory";
    mocks.registrationMode = "open";
    mocks.nodeEnv = "test";
    mocks.allowInsecureProductionProviders = false;
    mocks.publicAppUrl = "https://nexion.example";
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      $queryRaw: mocks.query,
      $executeRaw: mocks.execute,
    }));
  });

  it("keeps the checked-in migration manifest exact and ordered", async () => {
    const migrations = (await readdir(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect([...REQUIRED_DATABASE_MIGRATIONS]).toEqual(migrations);
    expect(new Set(REQUIRED_DATABASE_MIGRATIONS).size).toBe(REQUIRED_DATABASE_MIGRATIONS.length);
  });

  it("reports ready only after exact migrations, schema objects, and catalogs pass", async () => {
    successfulQueries();

    await expect(checkReadiness()).resolves.toEqual(READY);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 500, timeout: 3_000 });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(Array.from(mocks.execute.mock.calls[0]![0] as TemplateStringsArray).join(" ")).toContain("statement_timeout");
    expect(queryText(1)).toContain('FROM "_prisma_migrations"');
    expect(queryText(2)).toContain("current_schema()");
    expect(queryText(2)).toContain("pg_constraint");
    expect(queryText(2)).toContain("pg_index");
    expect(queryText(2)).toContain("pg_get_constraintdef");
    expect(queryText(2)).toContain("pg_get_indexdef");
    expect(queryText(2)).toContain("p.prosrc");
    expect(queryText(2)).toContain("c.convalidated");
    expect(queryText(2)).toContain("p.pronamespace = current_schema()::regnamespace");
    expect(queryText(2)).not.toContain("position(");
    expect(queryText(3)).toContain('FROM "LegalDocumentVersion"');
    expect(queryText(4)).toContain('FROM "Plan"');
  });

  it("uses a single in-flight probe for concurrent callers", async () => {
    let releaseConnectivity!: () => void;
    const connectivity = new Promise<void>((resolve) => { releaseConnectivity = resolve; });
    mocks.query.mockImplementationOnce(async () => {
      await connectivity;
      return [{ connected: 1 }];
    });
    mocks.query
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
      .mockResolvedValueOnce(legalRows())
      .mockResolvedValueOnce(planRows());

    const first = checkReadiness();
    const second = checkReadiness();
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    releaseConnectivity();
    await expect(Promise.all([first, second])).resolves.toEqual([READY, READY]);
  });

  it("keeps the database up but later components unavailable for a migration mismatch", async () => {
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations().slice(0, -1));

    await expect(checkReadiness()).resolves.toEqual({
      ready: false,
      releaseVersion: RELEASE_SCHEMA_VERSION,
      checks: {
        database: "up",
        migrations: "unavailable",
        schema: "unavailable",
        catalogs: "unavailable",
        configuration: "valid",
      },
    });
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an unexpected applied migration", [...appliedMigrations(), { ...appliedMigrations()[0]!, id: "unexpected", migrationName: "unexpected" }]],
    ["an in-progress migration", appliedMigrations().map((row, index) => index === 0 ? { ...row, finishedAt: null } : row)],
    ["a checksum-mismatched migration", appliedMigrations().map((row, index) => index === 0 ? { ...row, checksum: "0".repeat(64) } : row)],
  ])("fails closed for %s", async (_label, migrationRows) => {
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(migrationRows);

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { database: "up", migrations: "unavailable" },
    });
  });

  it("reports the database down when bounded transaction acquisition or connectivity fails", async () => {
    mocks.transaction.mockRejectedValueOnce(new Error("database unavailable"));

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: {
        database: "down",
        migrations: "unavailable",
        schema: "unavailable",
        catalogs: "unavailable",
        configuration: "valid",
      },
    });
  });

  it("fails closed when the consolidated final-schema probe detects drift", async () => {
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS.slice(1));

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { database: "up", migrations: "current", schema: "unavailable" },
    });
  });

  it("probes the shared rate-limit table when database limiting is selected", async () => {
    mocks.rateLimitProvider = "database";
    successfulQueries();
    mocks.query.mockResolvedValueOnce([]);

    await expect(checkReadiness()).resolves.toEqual(READY);
    expect(queryText(5)).toContain('FROM "RateLimitBucket"');
  });

  it("requires a recent successful reconciliation marker and bounded private-media probes in production", async () => {
    mocks.nodeEnv = "production";
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
      .mockResolvedValueOnce([{ valid: true }])
      .mockResolvedValueOnce(legalRows())
      .mockResolvedValueOnce(planRows());

    await expect(checkReadiness()).resolves.toEqual(READY);
    expect(queryText(3)).toContain("private-media-reconciliation");
    expect(queryText(3)).toContain("lastHealthyApplyAt");
    expect(queryText(3)).toContain("INTERVAL '24 hours'");
    expect(queryText(3)).toContain("unmanagedAvatarCount");
    expect(queryText(3)).toContain("unmanagedAttachmentCount");
    expect(queryText(3)).toContain("storage-object-cleanup");
    expect(queryText(3)).toContain("continuationRequired");
    expect(queryText(3)).toContain('LEFT JOIN "StorageObject" object ON object."id" = profile."avatarStorageObjectId"');
    expect(queryText(3)).toContain('profile."avatarStorageObjectId" IS NULL');
    expect(queryText(3)).toContain('profile."avatarUrl" IS DISTINCT FROM');
    expect(queryText(3)).toContain('LEFT JOIN "StorageObject" object ON object."id" = attachment."storageObjectId"');
    expect(queryText(3)).toContain('attachment."storageObjectId" IS NULL');
    expect(queryText(3)).toContain('object."checksum" !~');
    expect(queryText(3)).toContain("'DELETE_IN_PROGRESS'");
    expect(queryText(3)).toContain('"claimExpiresAt" <= clock_timestamp()');
    expect(queryText(3).match(/LIMIT 1/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("fails production schema admission when private-media reconciliation is stale or incomplete", async () => {
    mocks.nodeEnv = "production";
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
      .mockResolvedValueOnce([{ valid: false }]);

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { database: "up", migrations: "current", schema: "unavailable" },
    });
    expect(mocks.query).toHaveBeenCalledTimes(4);
  });

  it("permits unreconciled seeded media only for the explicit loopback insecure-provider harness", async () => {
    mocks.nodeEnv = "production";
    mocks.allowInsecureProductionProviders = true;
    mocks.publicAppUrl = "http://127.0.0.1:3100";
    successfulQueries();

    await expect(checkReadiness()).resolves.toEqual(READY);
    expect(mocks.query).toHaveBeenCalledTimes(5);
    expect(mocks.query.mock.calls.map((_call, index) => queryText(index)).join(" ")).not.toContain("private-media-reconciliation");

    vi.clearAllMocks();
    mocks.query.mockReset();
    mocks.execute.mockReset().mockResolvedValue(0);
    mocks.publicAppUrl = "https://nexion.example";
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
      .mockResolvedValueOnce([{ valid: false }]);

    await expect(checkReadiness()).resolves.toMatchObject({ ready: false, checks: { schema: "unavailable" } });
  });

  it.each([
    ["a missing current document", legalRows().slice(0, 1)],
    ["a mismatched checked-in hash", legalRows().map((row, index) => index ? row : { ...row, contentHash: "0".repeat(64) })],
  ])("fails closed for %s", async (_label, documents) => {
    successfulQueries(documents);
    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { database: "up", migrations: "current", schema: "current", catalogs: "unavailable" },
    });
  });

  it("fails closed when the server-enforced plan catalog drifts", async () => {
    mocks.query
      .mockResolvedValueOnce([{ connected: 1 }])
      .mockResolvedValueOnce(appliedMigrations())
      .mockResolvedValueOnce(RELEASE_DATABASE_OBJECTS)
      .mockResolvedValueOnce(legalRows())
      .mockResolvedValueOnce(planRows().map((plan, index) => index ? plan : { ...plan, dailyDiscoveryLimit: 999 }));

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { catalogs: "unavailable" },
    });
  });

  it("allows immutable historical legal versions while requiring both current rows", async () => {
    successfulQueries([...legalRows(), { ...legalRows()[0]!, version: "2026-01-01" }]);
    await expect(checkReadiness()).resolves.toEqual(READY);
  });

  it("accepts a deliberately closed registration mode without querying cohort capacity", async () => {
    mocks.registrationMode = "closed";
    successfulQueries();

    await expect(checkReadiness()).resolves.toEqual(READY);
    expect(mocks.query.mock.calls.map((_call, index) => queryText(index)).join(" ")).not.toContain('FROM "LaunchCohort"');
  });

  it("rejects an invalid registration configuration before acquiring a connection", async () => {
    mocks.registrationMode = "invalid";

    await expect(checkReadiness()).resolves.toMatchObject({
      ready: false,
      checks: { database: "down", configuration: "invalid" },
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("does not use an unbounded Promise.race timeout", async () => {
    const source = await readFile(path.join(process.cwd(), "src/lib/health/readiness.ts"), "utf8");
    expect(source).not.toContain("Promise.race");
    expect(source).toContain("statement_timeout");
  });
});
