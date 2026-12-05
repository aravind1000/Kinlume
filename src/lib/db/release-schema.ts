import { RELEASE_SCHEMA_MANIFEST } from "./migration-manifest";

export type AppliedMigrationLedgerRow = Readonly<{
  id: string;
  migrationName: string;
  checksum: string;
  startedAt: Date;
  finishedAt: Date | null;
  rolledBackAt: Date | null;
  appliedStepsCount: number;
}>;

export function assertReleaseMigrationLedger(rows: readonly AppliedMigrationLedgerRow[]): void {
  const expected = new Map(RELEASE_SCHEMA_MANIFEST.migrations.map((entry) => [entry.name, entry.sha256]));
  const successful = new Set<string>();
  for (const row of rows) {
    const checksum = expected.get(row.migrationName);
    if (!checksum) throw new Error("Database migration history does not match the release manifest");
    const rolledBack = row.rolledBackAt !== null;
    if (rolledBack) {
      if (row.finishedAt !== null) throw new Error("Database migration history does not match the release manifest");
      continue;
    }
    if (row.finishedAt === null || row.appliedStepsCount < 1 || row.checksum !== checksum) {
      throw new Error("Database migration history does not match the release manifest");
    }
    if (successful.has(row.migrationName)) {
      throw new Error("Database migration history does not match the release manifest");
    }
    successful.add(row.migrationName);
  }
  if (successful.size !== expected.size || [...expected.keys()].some((name) => !successful.has(name))) {
    throw new Error("Database migration history does not match the release manifest");
  }
}

export type ReleasePlanCatalogRow = Readonly<{
  code: "FREE" | "PRO" | "ELITE" | "BUSINESS";
  name: string;
  dailyDiscoveryLimit: number;
  monthlyAIQueryLimit: number;
  monthlyAdvancedSearchLimit: number;
  monthlyCompilerLimit: number;
  monthlyOpportunityLimit: number;
  active: boolean;
}>;

export const EXPECTED_RELEASE_PLAN_CATALOG = Object.freeze([
  Object.freeze({ code: "FREE", name: "Free", dailyDiscoveryLimit: 5, monthlyAIQueryLimit: 20, monthlyAdvancedSearchLimit: 10, monthlyCompilerLimit: 2, monthlyOpportunityLimit: 3, active: true }),
  Object.freeze({ code: "PRO", name: "Pro", dailyDiscoveryLimit: 20, monthlyAIQueryLimit: 200, monthlyAdvancedSearchLimit: 200, monthlyCompilerLimit: 20, monthlyOpportunityLimit: 20, active: true }),
  Object.freeze({ code: "ELITE", name: "Elite", dailyDiscoveryLimit: 50, monthlyAIQueryLimit: 1_000, monthlyAdvancedSearchLimit: -1, monthlyCompilerLimit: 100, monthlyOpportunityLimit: 100, active: true }),
  Object.freeze({ code: "BUSINESS", name: "Business", dailyDiscoveryLimit: -1, monthlyAIQueryLimit: -1, monthlyAdvancedSearchLimit: -1, monthlyCompilerLimit: -1, monthlyOpportunityLimit: -1, active: true }),
] as const satisfies readonly ReleasePlanCatalogRow[]);

export function assertReleasePlanCatalog(rows: readonly ReleasePlanCatalogRow[]): void {
  if (rows.length !== EXPECTED_RELEASE_PLAN_CATALOG.length) {
    throw new Error("Database plan catalog does not match the release plan catalog");
  }
  const byCode = new Map(rows.map((row) => [row.code, row]));
  if (byCode.size !== rows.length) throw new Error("Database plan catalog does not match the release plan catalog");
  for (const expected of EXPECTED_RELEASE_PLAN_CATALOG) {
    const actual = byCode.get(expected.code);
    if (!actual || (Object.keys(expected) as Array<keyof ReleasePlanCatalogRow>)
      .some((key) => actual[key] !== expected[key])) {
      throw new Error("Database plan catalog does not match the release plan catalog");
    }
  }
}
