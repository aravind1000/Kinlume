import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const migrationPath = "prisma/migrations/20260929151500_billing_worker_operations/migration.sql";
const migration = existsSync(migrationPath) ? readFileSync(migrationPath, "utf8") : "";
const manifest = readFileSync("prisma/migrations/release-manifest.json", "utf8");
const rehearsal = readFileSync("scripts/migration-rehearsal.mjs", "utf8");

function block(kind: "model" | "enum", name: string): string {
  const match = schema.match(new RegExp(`${kind} ${name} \\{([\\s\\S]*?)\\n\\}`, "m"));
  return match?.[1] ?? "";
}

describe("billing worker operation schema", () => {
  it("persists worker health without treating an overlapping run as success", () => {
    const run = block("model", "WorkerRun");
    expect(run).toMatch(/name\s+String\s+@id/);
    expect(run).toMatch(/lastRunId\s+String\?\s+@db\.Uuid/);
    expect(run).toMatch(/lastHolderId\s+String\?/);
    expect(run).toMatch(/lastFencingToken\s+BigInt\?/);
    expect(run).toMatch(/state\s+WorkerRunState\s+@default\(IDLE\)/);
    expect(run).toMatch(/lastStartedAt\s+DateTime\?/);
    expect(run).toMatch(/lastCompletedAt\s+DateTime\?/);
    expect(run).toMatch(/lastHealthyCheckAt\s+DateTime\?/);
    expect(run).toMatch(/lastHealthyApplyAt\s+DateTime\?/);
    expect(run).toMatch(/lastInterruptedAt\s+DateTime\?/);
  });

  it("uses a durable checkout attempt instead of audit-row age as checkout truth", () => {
    const attempt = block("model", "BillingCheckoutAttempt");
    expect(attempt).toMatch(/idempotencyKey\s+String\s+@unique/);
    expect(attempt).toMatch(/providerCheckoutId\s+String\?/);
    expect(attempt).toMatch(/status\s+BillingCheckoutStatus\s+@default\(RESERVED\)/);
    expect(attempt).toMatch(/expiresAt\s+DateTime\?/);
    expect(attempt).toMatch(/firstCompletedObservedAt\s+DateTime\?/);
    expect(attempt).toMatch(/lastCheckedAt\s+DateTime\?/);
    expect(attempt).toMatch(/nextCheckAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(attempt).toMatch(/lastErrorCode\s+String\?/);
    expect(attempt).toMatch(/revision\s+BigInt\s+@default\(1\)/);
    expect(attempt).toMatch(/reconciledAt\s+DateTime\?/);
    expect(attempt).toMatch(/claimId\s+String\?\s+@db\.Uuid/);
    expect(attempt).toMatch(/claimFencingToken\s+BigInt\?/);
    expect(attempt).toMatch(/@@index\(\[status, nextCheckAt, id\]/);
    expect(attempt).toMatch(/@@index\(\[claimExpiresAt\]/);
  });

  it("captures signed webhook receipts before provider enrichment without raw payloads", () => {
    const receipt = block("model", "PaymentWebhookReceipt");
    expect(receipt).toMatch(/providerEventId\s+String/);
    expect(receipt).toMatch(/providerEventCreatedAt\s+DateTime/);
    expect(receipt).toMatch(/payloadDigest\s+String/);
    expect(receipt).toMatch(/signatureDigest\s+String/);
    expect(receipt).toMatch(/status\s+PaymentWebhookReceiptStatus\s+@default\(PENDING\)/);
    expect(receipt).toMatch(/nextReconcileAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(receipt).toMatch(/revision\s+BigInt\s+@default\(1\)/);
    expect(receipt).toMatch(/@@unique\(\[provider, providerEventId\]/);
    expect(receipt).not.toMatch(/^\s*(payload|signature|rawPayload|rawSignature)\s+/m);
  });

  it("adds revisioned subscription observations and database-clock claim columns", () => {
    const subscription = block("model", "Subscription");
    expect(subscription).toMatch(/reconciliationRevision\s+BigInt\s+@default\(1\)/);
    expect(subscription).toMatch(/lastObservedProviderEventAt\s+DateTime\?/);
    expect(subscription).toMatch(/lastObservedProviderEventId\s+String\?/);
    expect(subscription).toMatch(/lastObservedAt\s+DateTime\?/);
    expect(subscription).toMatch(/lastReconciledAt\s+DateTime\?/);
    expect(subscription).toMatch(/nextReconcileAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(subscription).toMatch(/claimId\s+String\?\s+@db\.Uuid/);
    expect(subscription).toMatch(/claimFencingToken\s+BigInt\?/);
    expect(subscription).toMatch(/@@index\(\[nextReconcileAt, id\]/);
    expect(subscription).toMatch(/@@index\(\[claimExpiresAt\]/);
  });
});

describe("billing worker operation migration", () => {
  it("is the exact next additive migration in readiness and populated rehearsal", () => {
    expect(migration).not.toBe("");
    expect(migration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(migration).not.toMatch(/\bDROP\s+(TABLE|COLUMN|TYPE)\b/i);
    expect(manifest).toContain('"20260929151500_billing_worker_operations"');
    expect(rehearsal).toContain('"20260929151500_billing_worker_operations"');
    expect(rehearsal).toContain("billingWorkerOperationsUpgradeVerified");
  });

  it("installs due-work indexes and rejects malformed fences, revisions, and receipts", () => {
    for (const artifact of [
      "EmailJob_due_idx",
      "EmailDispatch_due_idx",
      "BillingCheckoutAttempt_due_idx",
      "BillingCheckoutAttempt_claimExpiresAt_idx",
      "PaymentWebhookReceipt_due_idx",
      "PaymentWebhookReceipt_claimExpiresAt_idx",
      "Subscription_nextReconcileAt_id_idx",
      "Subscription_claimExpiresAt_idx",
      "WorkerRun_state_lastStartedAt_idx",
    ]) expect(migration).toContain(`"${artifact}"`);

    for (const constraint of [
      "WorkerRun_identity_check",
      "WorkerRun_fencingToken_positive_check",
      "BillingCheckoutAttempt_revision_positive_check",
      "BillingCheckoutAttempt_claim_columns_check",
      "BillingCheckoutAttempt_completion_check",
      "PaymentWebhookReceipt_revision_positive_check",
      "PaymentWebhookReceipt_digest_format_check",
      "PaymentWebhookReceipt_claim_columns_check",
      "Subscription_reconciliationRevision_positive_check",
      "Subscription_reconciliation_claim_columns_check",
    ]) expect(migration).toContain(`CONSTRAINT "${constraint}"`);
  });
});
