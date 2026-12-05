import { parseBillingReconciliationArguments } from "@/server/workers/billing-reconciliation-command";

it("requires exactly one explicit billing reconciliation mode", () => {
  expect(() => parseBillingReconciliationArguments([])).toThrow("--apply or --dry-run");
  expect(() => parseBillingReconciliationArguments(["--apply", "--dry-run"])).toThrow("--apply or --dry-run");
});

it("parses bounded apply and dry-run options without implicit mutation", () => {
  expect(parseBillingReconciliationArguments(["--dry-run", "--limit=25"])).toEqual({ mode: "dry-run", full: false, maxRecords: 25 });
  expect(parseBillingReconciliationArguments(["--apply", "--full", "--limit=1000"])).toEqual({ mode: "apply", full: true, maxRecords: 1000 });
});

it.each([["--apply", "--limit=0"], ["--dry-run", "--limit=1001"], ["--apply", "--unknown"]])("rejects unsafe arguments: %s", (...args) => {
  expect(() => parseBillingReconciliationArguments(args)).toThrow("Usage:");
});

it("supports explicit continuously watched modes with bounded intervals", () => {
  expect(parseBillingReconciliationArguments(["--apply", "--watch"])).toEqual({ mode: "apply", full: false, maxRecords: 100, watch: true, intervalMs: 5000 });
  expect(parseBillingReconciliationArguments(["--dry-run", "--watch", "--interval-ms=300000"])).toMatchObject({ mode: "dry-run", watch: true, intervalMs: 300000 });
});

it.each([
  ["--watch"], ["--apply", "--interval-ms=5000"], ["--apply", "--watch", "--interval-ms=999"],
  ["--apply", "--watch", "--interval-ms=300001"], ["--apply", "--watch", "--watch"],
  ["--apply", "--watch", "--interval-ms=2000", "--interval-ms=3000"], ["--apply", "--full", "--full"],
])("rejects implicit mutation and ambiguous watch arguments: %j", (...args) => {
  expect(() => parseBillingReconciliationArguments(args)).toThrow("Usage:");
});
