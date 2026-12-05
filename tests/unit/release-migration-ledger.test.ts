import { describe, expect, it } from "vitest";
import { RELEASE_SCHEMA_MANIFEST } from "@/lib/db/migration-manifest";
import {
  assertReleaseMigrationLedger,
  type AppliedMigrationLedgerRow,
} from "@/lib/health/readiness";

function currentRows(): AppliedMigrationLedgerRow[] {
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

describe("release migration ledger admission", () => {
  it("accepts exactly one successful checksum-pinned application of every release migration", () => {
    expect(() => assertReleaseMigrationLedger(currentRows())).not.toThrow();
  });

  it("accepts a historical rolled-back attempt only when a valid completed application exists", () => {
    const valid = currentRows();
    const first = valid[0]!;
    expect(() => assertReleaseMigrationLedger([
      {
        ...first,
        id: "historical-rollback",
        checksum: "0".repeat(64),
        finishedAt: null,
        rolledBackAt: new Date("2026-09-30T00:00:02.000Z"),
        appliedStepsCount: 0,
      },
      ...valid,
    ])).not.toThrow();
  });

  it.each([
    ["a missing required migration", () => currentRows().slice(1)],
    ["a checksum-mismatched completed migration", () => currentRows().map((row, index) => index ? row : { ...row, checksum: "0".repeat(64) })],
    ["an unresolved failed migration", () => currentRows().map((row, index) => index ? row : { ...row, finishedAt: null, rolledBackAt: null })],
    ["a zero-step completed migration", () => currentRows().map((row, index) => index ? row : { ...row, appliedStepsCount: 0 })],
    ["an unexpected completed migration", () => [...currentRows(), {
      ...currentRows()[0]!, id: "unexpected", migrationName: "20990101000000_unreviewed",
    }]],
    ["an unexpected rolled-back migration", () => [...currentRows(), {
      ...currentRows()[0]!, id: "unexpected-rollback", migrationName: "20990101000000_unreviewed",
      finishedAt: null, rolledBackAt: new Date("2026-09-30T00:00:02.000Z"), appliedStepsCount: 0,
    }]],
  ])("rejects %s", (_label, rows) => {
    expect(() => assertReleaseMigrationLedger(rows())).toThrow("release manifest");
  });
});
