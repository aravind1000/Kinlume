import { describe, expect, it } from "vitest";
import {
  assertReleasePlanCatalog,
  EXPECTED_RELEASE_PLAN_CATALOG,
  type ReleasePlanCatalogRow,
} from "@/lib/db/release-schema";

function currentRows(): ReleasePlanCatalogRow[] {
  return EXPECTED_RELEASE_PLAN_CATALOG.map((plan) => ({ ...plan }));
}

describe("release plan catalog admission", () => {
  it("accepts the exact active server-enforced plan catalog", () => {
    expect(() => assertReleasePlanCatalog(currentRows())).not.toThrow();
  });

  it.each([
    ["a missing plan", () => currentRows().slice(1)],
    ["an inactive plan", () => currentRows().map((row, index) => index ? row : { ...row, active: false })],
    ["a renamed plan", () => currentRows().map((row, index) => index ? row : { ...row, name: "Free forever-ish" })],
    ["a weakened paid limit", () => currentRows().map((row) => row.code === "PRO" ? { ...row, monthlyAIQueryLimit: 999_999 } : row)],
    ["a duplicate plan", () => [...currentRows(), currentRows()[0]!]],
  ])("rejects %s", (_label, rows) => {
    expect(() => assertReleasePlanCatalog(rows())).toThrow("plan catalog");
  });
});
