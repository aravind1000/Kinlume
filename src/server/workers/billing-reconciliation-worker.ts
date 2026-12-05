import { createHash, randomUUID } from "node:crypto";
import {
  Prisma,
  type BillingCheckoutAttempt,
  type PaymentWebhookReceipt,
  type Plan,
  type PrismaClient,
  type Subscription,
  type User,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { ApiError } from "@/lib/http/errors";
import { getEnv } from "@/lib/config/env";
import { getPaymentProvider, type CheckoutRecord, type PaymentProvider, type SubscriptionRecord } from "@/server/providers/payment";
import { measureWorkerRun } from "@/server/workers/observability";
import {
  applyProviderSubscriptionObservation,
  type SubscriptionObservationReservation,
  type SubscriptionObservationResult,
} from "@/server/services/billing-service";
import {
  acquireWorkerLease,
  createWorkerClaimIdentity,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
  type WorkerLeaseGrant,
} from "@/server/services/worker-lease";

const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_CLAIM_TTL_MS = 45_000;
const DEFAULT_MAX_RECORDS = 100;
const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const MAX_RETRY_DELAY_MS = 6 * 60 * 60_000;
const BASE_RETRY_DELAY_MS = 30_000;
const MAX_OPTION_TTL_MS = 86_400_000;
const CHECKOUT_CONFIRMATION_GRACE_MS = 24 * 60 * 60_000;

export type BillingFailure = Readonly<{ code: string; retryable: boolean }>;

export type BillingWorkerSummary = Readonly<{
  state: "SUCCEEDED" | "FAILED" | "INTERRUPTED" | "OVERLAP";
  mode: "apply" | "dry-run";
  leaseAcquired: boolean;
  fencingToken?: bigint;
  receiptsChecked: number;
  subscriptionsChecked: number;
  checkoutsChecked: number;
  applied: number;
  ignored: number;
  quarantined: number;
  retried: number;
  stale: number;
  pending: number;
  continuationRequired: boolean;
  errors: ReadonlyMap<string, number>;
}>;

export type BillingWorkerJsonSummary = Omit<BillingWorkerSummary, "fencingToken" | "errors"> & Readonly<{
  fencingToken?: string;
  errors: Readonly<Record<string, number>>;
}>;

export type BillingReconciliationWorkerOptions = Readonly<{
  database?: PrismaClient;
  provider?: PaymentProvider;
  mode: "apply" | "dry-run";
  full?: boolean;
  maxRecords?: number;
  workerName?: string;
  holderId?: string;
  leaseTtlMs?: number;
  claimTtlMs?: number;
  providerTimeoutMs?: number;
  signal?: AbortSignal;
}>;

type MutableSummary = {
  state: BillingWorkerSummary["state"];
  mode: BillingWorkerSummary["mode"];
  leaseAcquired: boolean;
  fencingToken?: bigint;
  receiptsChecked: number;
  subscriptionsChecked: number;
  checkoutsChecked: number;
  applied: number;
  ignored: number;
  quarantined: number;
  retried: number;
  stale: number;
  pending: number;
  continuationRequired: boolean;
  errors: Map<string, number>;
};

type ClaimIdentity = Readonly<{
  claimId: string;
  claimHolderId: string;
  claimFencingToken: bigint;
  claimExpiresAt: Date;
}>;

type ClaimedReceipt = Readonly<{
  kind: "WEBHOOK";
  record: PaymentWebhookReceipt;
  claim: ClaimIdentity;
  observedAt: Date;
  reservation: SubscriptionObservationReservation | null;
}>;

type ClaimedSubscription = Readonly<{
  kind: "SUBSCRIPTION";
  record: Subscription;
  claim: ClaimIdentity;
  observedAt: Date;
}>;

type CheckoutWithRelations = BillingCheckoutAttempt & {
  user: Pick<User, "email" | "status">;
  plan: Pick<Plan, "code" | "active">;
};

type ClaimedCheckout = Readonly<{
  kind: "CHECKOUT";
  record: CheckoutWithRelations;
  claim: ClaimIdentity;
  observedAt: Date;
}>;

type ClaimedBillingWork = ClaimedReceipt | ClaimedSubscription | ClaimedCheckout;

function deterministicFraction(seed: string): number {
  return createHash("sha256").update(seed, "utf8").digest().readUInt32BE(0) / 0xffff_ffff;
}

export function billingRetryDelayMs(recordId: string, attempt: number): number {
  const boundedAttempt = Math.max(1, Math.min(32, Math.trunc(attempt)));
  const exponential = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * (2 ** (boundedAttempt - 1)));
  return Math.min(MAX_RETRY_DELAY_MS, Math.round(exponential * (0.8 + deterministicFraction(`${recordId}:${boundedAttempt}`) * 0.4)));
}

export function classifyBillingFailure(error: unknown, attempt: number): BillingFailure {
  if (attempt >= 8) return { code: "ATTEMPT_LIMIT", retryable: false };
  if (error instanceof ApiError) {
    if (error.status === 408) return { code: "PROVIDER_TIMEOUT", retryable: true };
    if (error.status === 429) return { code: "PROVIDER_RATE_LIMITED", retryable: true };
    if (error.status >= 500) return { code: "PROVIDER_UNAVAILABLE", retryable: true };
    return { code: "PROVIDER_REJECTED", retryable: false };
  }
  if (error instanceof DOMException && error.name === "AbortError") return { code: "PROVIDER_TIMEOUT", retryable: true };
  return { code: "UNEXPECTED_FAILURE", retryable: true };
}

export function toBillingWorkerJsonSummary(summary: BillingWorkerSummary): BillingWorkerJsonSummary {
  const { fencingToken, errors, ...rest } = summary;
  const safeErrors = new Map<string, number>();
  for (const [rawCode, rawCount] of errors) {
    const code = /^[A-Z][A-Z0-9_]{0,99}$/.test(rawCode) ? rawCode : "UNEXPECTED_FAILURE";
    const count = Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : 1;
    safeErrors.set(code, (safeErrors.get(code) ?? 0) + count);
  }
  return Object.freeze({
    ...rest,
    ...(fencingToken === undefined ? {} : { fencingToken: fencingToken.toString(10) }),
    errors: Object.freeze(Object.fromEntries([...safeErrors].sort(([left], [right]) => left.localeCompare(right)))),
  });
}

function mutableSummary(mode: "apply" | "dry-run"): MutableSummary {
  return {
    state: "FAILED",
    mode,
    leaseAcquired: false,
    receiptsChecked: 0,
    subscriptionsChecked: 0,
    checkoutsChecked: 0,
    applied: 0,
    ignored: 0,
    quarantined: 0,
    retried: 0,
    stale: 0,
    pending: 0,
    continuationRequired: false,
    errors: new Map(),
  };
}

function freezeSummary(summary: MutableSummary): BillingWorkerSummary {
  return Object.freeze({ ...summary, errors: new Map(summary.errors) });
}

function incrementError(summary: MutableSummary, code?: string): void {
  if (!code) return;
  const safeCode = /^[A-Z][A-Z0-9_]{0,99}$/.test(code) ? code : "UNEXPECTED_FAILURE";
  summary.errors.set(safeCode, (summary.errors.get(safeCode) ?? 0) + 1);
}

function validateOption(name: string, value: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError(`${name} is outside its supported range`);
}

function providerSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

/** Returns the database clock while locking the exact lease against takeover. */
async function fencedClock(tx: Prisma.TransactionClient, lease: WorkerLeaseGrant): Promise<Date | null> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`
    SELECT clock_timestamp() AS "now"
    FROM "WorkerLease"
    WHERE "name" = ${lease.name}
      AND "holderId" = ${lease.holderId}
      AND "fencingToken" = ${lease.fencingToken}
      AND "expiresAt" > clock_timestamp()
    FOR UPDATE
  `);
  const now = rows[0]?.now;
  return now instanceof Date && !Number.isNaN(now.getTime()) ? now : null;
}

function claimIdentity(lease: WorkerLeaseGrant, claimTtlMs: number, now: Date): ClaimIdentity {
  const identity = createWorkerClaimIdentity(lease);
  return { ...identity, claimExpiresAt: new Date(now.getTime() + claimTtlMs) };
}

async function claimNextBillingWork(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  claimTtlMs: number,
  full: boolean,
  providerName: string,
): Promise<ClaimedBillingWork | null | "FENCED"> {
  return database.$transaction(async (tx) => {
    const now = await fencedClock(tx, lease);
    if (!now) return "FENCED" as const;
    const rows = await tx.$queryRaw<Array<{ kind: "WEBHOOK" | "CHECKOUT" | "SUBSCRIPTION"; id: string }>>(Prisma.sql`
      WITH "webhookCandidate" AS (
        SELECT 'WEBHOOK'::text AS "kind", "id", "nextReconcileAt" AS "dueAt"
        FROM "PaymentWebhookReceipt"
        WHERE "status" IN ('PENDING', 'FAILED')
          AND "nextReconcileAt" <= ${now}
          AND ("claimId" IS NULL OR "claimExpiresAt" <= ${now})
        ORDER BY "nextReconcileAt", "id"
        LIMIT 1 FOR UPDATE SKIP LOCKED
      ), "checkoutCandidate" AS (
        SELECT 'CHECKOUT'::text AS "kind", "id", "nextCheckAt" AS "dueAt"
        FROM "BillingCheckoutAttempt"
        WHERE "status" IN ('RESERVED', 'OPEN', 'COMPLETED', 'FAILED')
          AND "nextCheckAt" <= ${now}
          AND ("claimId" IS NULL OR "claimExpiresAt" <= ${now})
        ORDER BY "nextCheckAt", "id"
        LIMIT 1 FOR UPDATE SKIP LOCKED
      ), "subscriptionCandidate" AS (
        SELECT 'SUBSCRIPTION'::text AS "kind", "id", "nextReconcileAt" AS "dueAt"
        FROM "Subscription"
        WHERE "provider" = ${providerName}
          AND "providerSubscriptionId" IS NOT NULL
          AND (${full} OR "nextReconcileAt" <= ${now})
          AND ("claimId" IS NULL OR "claimExpiresAt" <= ${now})
        ORDER BY "nextReconcileAt", "id"
        LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      SELECT "kind", "id" FROM (
        SELECT * FROM "webhookCandidate"
        UNION ALL SELECT * FROM "checkoutCandidate"
        UNION ALL SELECT * FROM "subscriptionCandidate"
      ) AS "candidate"
      ORDER BY "dueAt", "id", "kind"
      LIMIT 1
    `);
    const candidate = rows[0];
    if (!candidate) return null;
    const claim = claimIdentity(lease, claimTtlMs, now);
    const claimData = {
      claimId: claim.claimId,
      claimHolderId: claim.claimHolderId,
      claimFencingToken: claim.claimFencingToken,
      claimedAt: now,
      claimExpiresAt: claim.claimExpiresAt,
    } as const;
    if (candidate.kind === "WEBHOOK") {
      const updated = await tx.paymentWebhookReceipt.updateMany({ where: { id: candidate.id, status: { in: ["PENDING", "FAILED"] }, nextReconcileAt: { lte: now }, OR: [{ claimId: null }, { claimExpiresAt: { lte: now } }] }, data: claimData });
      if (updated.count !== 1) return null;
      const record = await tx.paymentWebhookReceipt.findUniqueOrThrow({ where: { id: candidate.id } });
      const local = record.subscriptionExternalId ? await tx.subscription.findUnique({ where: { providerSubscriptionId: record.subscriptionExternalId } }) : null;
      const reservation = local?.providerSubscriptionId ? {
        userId: local.userId,
        provider: local.provider,
        subscriptionId: local.id,
        providerSubscriptionId: local.providerSubscriptionId,
        providerCustomerId: local.providerCustomerId,
        reconciliationRevision: local.reconciliationRevision,
      } satisfies SubscriptionObservationReservation : null;
      return { kind: "WEBHOOK", record, claim, observedAt: now, reservation };
    }
    if (candidate.kind === "CHECKOUT") {
      const updated = await tx.billingCheckoutAttempt.updateMany({ where: { id: candidate.id, status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED"] }, nextCheckAt: { lte: now }, OR: [{ claimId: null }, { claimExpiresAt: { lte: now } }] }, data: claimData });
      if (updated.count !== 1) return null;
      const record = await tx.billingCheckoutAttempt.findUniqueOrThrow({ where: { id: candidate.id }, include: { user: { select: { email: true, status: true } }, plan: { select: { code: true, active: true } } } });
      return { kind: "CHECKOUT", record, claim, observedAt: now };
    }
    const updated = await tx.subscription.updateMany({ where: { id: candidate.id, OR: [{ claimId: null }, { claimExpiresAt: { lte: now } }] }, data: claimData });
    if (updated.count !== 1) return null;
    const record = await tx.subscription.findUniqueOrThrow({ where: { id: candidate.id } });
    return { kind: "SUBSCRIPTION", record, claim, observedAt: now };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function exactClaimWhere(work: ClaimedBillingWork) {
  return {
    id: work.record.id,
    claimId: work.claim.claimId,
    claimHolderId: work.claim.claimHolderId,
    claimFencingToken: work.claim.claimFencingToken,
    claimExpiresAt: { gt: new Date(0) },
  } as const;
}

async function claimIsCurrent(tx: Prisma.TransactionClient, lease: WorkerLeaseGrant, work: ClaimedBillingWork, now: Date): Promise<boolean> {
  const table = work.kind === "WEBHOOK" ? "PaymentWebhookReceipt" : work.kind === "CHECKOUT" ? "BillingCheckoutAttempt" : "Subscription";
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "currentLease" AS MATERIALIZED (
      SELECT "name"
      FROM "WorkerLease"
      WHERE "name" = ${lease.name}
        AND "holderId" = ${lease.holderId}
        AND "fencingToken" = ${lease.fencingToken}
        AND "expiresAt" > ${now}
      FOR UPDATE
    )
    SELECT "record"."id"
    FROM "currentLease"
    JOIN ${Prisma.raw(`"${table}"`)} AS "record" ON TRUE
    WHERE "record"."id" = ${work.record.id}
      AND "record"."claimId" = ${work.claim.claimId}::uuid
      AND "record"."claimHolderId" = ${work.claim.claimHolderId}
      AND "record"."claimFencingToken" = ${work.claim.claimFencingToken}
      AND "record"."claimExpiresAt" > ${now}
    FOR UPDATE OF "record"
  `);
  return rows.length === 1;
}

async function markProviderAttempt(database: PrismaClient, lease: WorkerLeaseGrant, work: ClaimedReceipt | ClaimedCheckout): Promise<boolean> {
  return database.$transaction(async (tx) => {
    const now = await fencedClock(tx, lease);
    if (!now || !(await claimIsCurrent(tx, lease, work, now))) return false;
    const updated = work.kind === "WEBHOOK"
      ? await tx.paymentWebhookReceipt.updateMany({ where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } }, data: { attemptCount: { increment: 1 } } })
      : await tx.billingCheckoutAttempt.updateMany({ where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } }, data: { attemptCount: { increment: 1 } } });
    return updated.count === 1;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function finalizeFailure(database: PrismaClient, lease: WorkerLeaseGrant, work: ClaimedBillingWork, failure: BillingFailure): Promise<"RETRIED" | "QUARANTINED" | "FENCED"> {
  return database.$transaction(async (tx) => {
    const now = await fencedClock(tx, lease);
    if (!now || !(await claimIsCurrent(tx, lease, work, now))) return "FENCED" as const;
    const attempt = work.kind === "SUBSCRIPTION" ? 1 : work.record.attemptCount + 1;
    const next = new Date(now.getTime() + (failure.retryable ? billingRetryDelayMs(work.record.id, attempt) : 24 * 60 * 60_000));
    const clearClaim = { claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null } as const;
    if (work.kind === "WEBHOOK") {
      const updated = await tx.paymentWebhookReceipt.updateMany({
        where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } },
        data: failure.retryable
          ? { status: "FAILED", lastErrorCode: failure.code, nextReconcileAt: next, revision: { increment: 1 }, ...clearClaim }
          : { status: "QUARANTINED", lastErrorCode: failure.code, quarantinedAt: now, revision: { increment: 1 }, ...clearClaim },
      });
      return updated.count === 1 ? failure.retryable ? "RETRIED" : "QUARANTINED" : "FENCED";
    }
    if (work.kind === "CHECKOUT") {
      const updated = await tx.billingCheckoutAttempt.updateMany({
        where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } },
        data: failure.retryable
          ? { status: "FAILED", lastErrorCode: failure.code, nextCheckAt: next, revision: { increment: 1 }, ...clearClaim }
          : { status: "QUARANTINED", lastErrorCode: failure.code, nextCheckAt: next, revision: { increment: 1 }, ...clearClaim },
      });
      return updated.count === 1 ? failure.retryable ? "RETRIED" : "QUARANTINED" : "FENCED";
    }
    const updated = await tx.subscription.updateMany({ where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } }, data: { reconciliationErrorCode: failure.code, nextReconcileAt: next, ...clearClaim } });
    if (updated.count !== 1) return "FENCED";
    if (!failure.retryable) {
      const free = await tx.plan.findUnique({ where: { code: "FREE" } });
      if (free) await tx.user.updateMany({ where: { id: work.record.userId }, data: { planId: free.id, planCode: "FREE" } });
    }
    return failure.retryable ? "RETRIED" : "QUARANTINED";
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function recordResult(summary: MutableSummary, outcome: string, errorCode?: string): void {
  if (outcome === "APPLIED") summary.applied += 1;
  else if (outcome === "IGNORED") summary.ignored += 1;
  else if (outcome === "QUARANTINED") summary.quarantined += 1;
  else if (outcome === "RETRIED") summary.retried += 1;
  else if (outcome === "STALE") summary.stale += 1;
  incrementError(summary, errorCode);
}

async function finalizeReceipt(
  tx: Prisma.TransactionClient,
  work: ClaimedReceipt,
  now: Date,
  result: SubscriptionObservationResult,
  userId: string | null,
): Promise<boolean> {
  const clearClaim = { claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null } as const;
  const baseWhere = { ...exactClaimWhere(work), claimExpiresAt: { gt: now }, revision: work.record.revision };
  if (result.outcome === "APPLIED" || result.outcome === "IGNORED") {
    const updated = await tx.paymentWebhookReceipt.updateMany({ where: baseWhere, data: { status: result.outcome === "APPLIED" ? "APPLIED" : "IGNORED", processedAt: now, userId, subscriptionId: result.subscriptionId ?? null, lastErrorCode: null, revision: { increment: 1 }, ...clearClaim } });
    return updated.count === 1;
  }
  if (result.outcome === "QUARANTINED") {
    const updated = await tx.paymentWebhookReceipt.updateMany({ where: baseWhere, data: { status: "QUARANTINED", quarantinedAt: now, lastErrorCode: result.errorCode ?? "OBSERVATION_QUARANTINED", revision: { increment: 1 }, ...clearClaim } });
    return updated.count === 1;
  }
  if (result.outcome === "STALE") {
    const updated = await tx.paymentWebhookReceipt.updateMany({ where: baseWhere, data: { status: "FAILED", nextReconcileAt: new Date(now.getTime() + 5_000), lastErrorCode: "OBSERVATION_STALE", revision: { increment: 1 }, ...clearClaim } });
    return updated.count === 1;
  }
  return false;
}

async function processReceipt(database: PrismaClient, provider: PaymentProvider, lease: WorkerLeaseGrant, work: ClaimedReceipt, timeoutMs: number, signal?: AbortSignal): Promise<{ outcome: string; errorCode?: string }> {
  if (!work.record.subscriptionExternalId) return { outcome: "IGNORED" };
  if (!(await markProviderAttempt(database, lease, work))) return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
  let external: SubscriptionRecord;
  try {
    external = await provider.getSubscription(work.record.subscriptionExternalId, { signal: providerSignal(signal, timeoutMs) });
  } catch (error) {
    const failure = classifyBillingFailure(error, work.record.attemptCount + 1);
    return { outcome: await finalizeFailure(database, lease, work, failure), errorCode: failure.code };
  }
  return database.$transaction(async (tx) => {
    const reservation = work.reservation ?? {
      userId: work.record.userId ?? external.userId ?? "",
      provider: work.record.provider,
      subscriptionId: null,
      providerSubscriptionId: work.record.subscriptionExternalId!,
      providerCustomerId: null,
      reconciliationRevision: null,
    } satisfies SubscriptionObservationReservation;
    const result = await applyProviderSubscriptionObservation(tx, {
      reservation,
      external,
      observedAt: work.record.providerEventCreatedAt,
      observationId: work.record.providerEventId,
      guard: (guardTx, now) => claimIsCurrent(guardTx, lease, work, now),
    });
    if (result.outcome === "FENCED") return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
    const now = await fencedClock(tx, lease);
    if (!now || !(await finalizeReceipt(tx, work, now, result, reservation.userId || null))) throw new Error("Billing receipt finalization lost its fence");
    return { outcome: result.outcome, errorCode: result.errorCode };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function releaseSubscriptionClaim(tx: Prisma.TransactionClient, work: ClaimedSubscription, now: Date, errorCode: string | null): Promise<boolean> {
  const updated = await tx.subscription.updateMany({
    where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now } },
    data: { reconciliationErrorCode: errorCode, nextReconcileAt: new Date(now.getTime() + 5 * 60_000), claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null },
  });
  return updated.count === 1;
}

async function processSubscription(database: PrismaClient, provider: PaymentProvider, lease: WorkerLeaseGrant, work: ClaimedSubscription, timeoutMs: number, signal?: AbortSignal): Promise<{ outcome: string; errorCode?: string }> {
  if (!work.record.providerSubscriptionId) return { outcome: "QUARANTINED", errorCode: "MISSING_PROVIDER_SUBSCRIPTION" };
  let external: SubscriptionRecord;
  try {
    external = await provider.getSubscription(work.record.providerSubscriptionId, { signal: providerSignal(signal, timeoutMs) });
  } catch (error) {
    const failure = classifyBillingFailure(error, 1);
    return { outcome: await finalizeFailure(database, lease, work, failure), errorCode: failure.code };
  }
  return database.$transaction(async (tx) => {
    const reservation: SubscriptionObservationReservation = { userId: work.record.userId, provider: work.record.provider, subscriptionId: work.record.id, providerSubscriptionId: work.record.providerSubscriptionId!, providerCustomerId: work.record.providerCustomerId, reconciliationRevision: work.record.reconciliationRevision };
    const result = await applyProviderSubscriptionObservation(tx, { reservation, external, observedAt: work.observedAt, observationId: `reconcile:${work.claim.claimId}`, guard: (guardTx, now) => claimIsCurrent(guardTx, lease, work, now) });
    if (result.outcome === "APPLIED" || result.outcome === "FENCED") return { outcome: result.outcome, errorCode: result.errorCode };
    const now = await fencedClock(tx, lease);
    if (!now) return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
    if (result.outcome === "QUARANTINED") {
      const released = await releaseSubscriptionClaim(tx, work, now, result.errorCode ?? "OBSERVATION_QUARANTINED");
      if (released) {
        const free = await tx.plan.findUnique({ where: { code: "FREE" } });
        if (free) await tx.user.updateMany({ where: { id: work.record.userId }, data: { planId: free.id, planCode: "FREE" } });
      }
      return { outcome: released ? "QUARANTINED" : "FENCED", errorCode: result.errorCode };
    }
    const released = await releaseSubscriptionClaim(tx, work, now, result.outcome === "IGNORED" ? null : "OBSERVATION_STALE");
    return { outcome: released ? result.outcome : "FENCED", errorCode: result.outcome === "STALE" ? "OBSERVATION_STALE" : undefined };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function checkoutInput(work: ClaimedCheckout) {
  return {
    userId: work.record.userId,
    email: work.record.user.email,
    planCode: work.record.plan.code as "PRO" | "ELITE" | "BUSINESS",
    ...(work.record.providerCustomerId ? { customerId: work.record.providerCustomerId } : {}),
    successUrl: `${getEnv().NEXT_PUBLIC_APP_URL}/billing?billing=success`,
    cancelUrl: `${getEnv().NEXT_PUBLIC_APP_URL}/billing?billing=cancelled`,
    idempotencyKey: work.record.idempotencyKey,
  };
}

async function stageCheckout(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  work: ClaimedCheckout,
  checkout: CheckoutRecord,
): Promise<{ outcome: "OPEN" | "EXPIRED" | "PENDING_SUBSCRIPTION" | "RETRIED" | "QUARANTINED" | "FENCED"; work?: ClaimedCheckout; reservation?: SubscriptionObservationReservation; errorCode?: string }> {
  return database.$transaction(async (tx) => {
    const now = await fencedClock(tx, lease);
    if (!now || !(await claimIsCurrent(tx, lease, work, now))) return { outcome: "FENCED" as const, errorCode: "CLAIM_FENCED" };
    if ((work.record.providerCheckoutId && checkout.id !== work.record.providerCheckoutId) || !checkout.id.trim() || !Number.isSafeInteger(checkout.expiresAt)) {
      const errorCode = "CHECKOUT_IDENTITY_MISMATCH";
      const updated = await tx.billingCheckoutAttempt.updateMany({
        where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now }, revision: work.record.revision },
        data: {
          status: "QUARANTINED",
          lastErrorCode: errorCode,
          nextCheckAt: new Date(now.getTime() + 24 * 60 * 60_000),
          revision: { increment: 1 },
          claimId: null,
          claimHolderId: null,
          claimFencingToken: null,
          claimedAt: null,
          claimExpiresAt: null,
        },
      });
      return { outcome: updated.count === 1 ? "QUARANTINED" as const : "FENCED" as const, errorCode };
    }
    const clearClaim = { claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null } as const;
    if (checkout.status === "open" || checkout.status === "expired") {
      const status = checkout.status === "open" ? "OPEN" as const : "EXPIRED" as const;
      const updated = await tx.billingCheckoutAttempt.updateMany({
        where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now }, revision: work.record.revision },
        data: { providerCheckoutId: checkout.id, status, expiresAt: new Date(checkout.expiresAt * 1000), lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + (status === "OPEN" ? 5 * 60_000 : 24 * 60 * 60_000)), lastErrorCode: null, revision: { increment: 1 }, ...clearClaim },
      });
      return { outcome: updated.count === 1 ? status : "FENCED" as const };
    }
    const firstObserved = work.record.firstCompletedObservedAt ?? now;
    if (!checkout.subscriptionId) {
      const stale = now.getTime() - firstObserved.getTime() >= CHECKOUT_CONFIRMATION_GRACE_MS;
      const updated = await tx.billingCheckoutAttempt.updateMany({
        where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now }, revision: work.record.revision },
        data: { providerCheckoutId: checkout.id, status: stale ? "QUARANTINED" : "COMPLETED", expiresAt: new Date(checkout.expiresAt * 1000), firstCompletedObservedAt: firstObserved, lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + (stale ? 24 * 60 * 60_000 : 30_000)), lastErrorCode: stale ? "CHECKOUT_SUBSCRIPTION_MISSING" : null, revision: { increment: 1 }, ...clearClaim },
      });
      return { outcome: updated.count !== 1 ? "FENCED" : stale ? "QUARANTINED" : "RETRIED", errorCode: stale ? "CHECKOUT_SUBSCRIPTION_MISSING" : undefined };
    }
    const local = await tx.subscription.findUnique({ where: { providerSubscriptionId: checkout.subscriptionId } });
    const reservation: SubscriptionObservationReservation = local?.providerSubscriptionId
      ? { userId: local.userId, provider: local.provider, subscriptionId: local.id, providerSubscriptionId: local.providerSubscriptionId, providerCustomerId: local.providerCustomerId, reconciliationRevision: local.reconciliationRevision }
      : { userId: work.record.userId, provider: work.record.provider, subscriptionId: null, providerSubscriptionId: checkout.subscriptionId, providerCustomerId: work.record.providerCustomerId, reconciliationRevision: null };
    const updated = await tx.billingCheckoutAttempt.updateMany({
      where: { ...exactClaimWhere(work), claimExpiresAt: { gt: now }, revision: work.record.revision },
      data: { providerCheckoutId: checkout.id, providerSubscriptionId: checkout.subscriptionId, status: "COMPLETED", expiresAt: new Date(checkout.expiresAt * 1000), firstCompletedObservedAt: firstObserved, lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + 30_000), lastErrorCode: null, revision: { increment: 1 } },
    });
    if (updated.count !== 1) return { outcome: "FENCED" as const };
    return { outcome: "PENDING_SUBSCRIPTION" as const, work: { ...work, record: { ...work.record, providerCheckoutId: checkout.id, providerSubscriptionId: checkout.subscriptionId, status: "COMPLETED", firstCompletedObservedAt: firstObserved, revision: work.record.revision + 1n } }, reservation };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function processCheckout(database: PrismaClient, provider: PaymentProvider, lease: WorkerLeaseGrant, work: ClaimedCheckout, timeoutMs: number, signal?: AbortSignal): Promise<{ outcome: string; errorCode?: string }> {
  if (work.record.user.status !== "ACTIVE" || !work.record.plan.active || !["PRO", "ELITE", "BUSINESS"].includes(work.record.plan.code)) {
    const failure = { code: "CHECKOUT_OWNERSHIP_MISMATCH", retryable: false };
    return { outcome: await finalizeFailure(database, lease, work, failure), errorCode: failure.code };
  }
  // Razorpay subscription creation has no documented idempotency guarantee.
  // A crashed/timed-out create may have succeeded remotely; never replay it.
  if (provider.name === "razorpay" && !work.record.providerCheckoutId) {
    const failure = { code: "CHECKOUT_CREATE_UNCERTAIN", retryable: false };
    return { outcome: await finalizeFailure(database, lease, work, failure), errorCode: failure.code };
  }
  if (!(await markProviderAttempt(database, lease, work))) return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
  let checkout: CheckoutRecord;
  try {
    checkout = work.record.providerCheckoutId
      ? await provider.getCheckout(work.record.providerCheckoutId, { signal: providerSignal(signal, timeoutMs) })
      : await provider.createCheckout(checkoutInput(work), { signal: providerSignal(signal, timeoutMs) });
  } catch (error) {
    const failure = classifyBillingFailure(error, work.record.attemptCount + 1);
    return { outcome: await finalizeFailure(database, lease, work, failure), errorCode: failure.code };
  }
  const staged = await stageCheckout(database, lease, work, checkout);
  if (staged.outcome !== "PENDING_SUBSCRIPTION" || !staged.work || !staged.reservation) return { outcome: staged.outcome === "OPEN" || staged.outcome === "EXPIRED" ? "IGNORED" : staged.outcome, errorCode: staged.errorCode };
  let external: SubscriptionRecord;
  try {
    external = await provider.getSubscription(staged.reservation.providerSubscriptionId, { signal: providerSignal(signal, timeoutMs) });
  } catch (error) {
    const failure = classifyBillingFailure(error, staged.work.record.attemptCount + 1);
    return { outcome: await finalizeFailure(database, lease, staged.work, failure), errorCode: failure.code };
  }
  return database.$transaction(async (tx) => {
    if (external.planCode !== staged.work!.record.plan.code || external.userId !== staged.work!.record.userId) {
      const now = await fencedClock(tx, lease);
      if (!now || !(await claimIsCurrent(tx, lease, staged.work!, now))) return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
      const updated = await tx.billingCheckoutAttempt.updateMany({ where: { ...exactClaimWhere(staged.work!), claimExpiresAt: { gt: now }, revision: staged.work!.record.revision }, data: { status: "QUARANTINED", lastErrorCode: "CHECKOUT_SUBSCRIPTION_MISMATCH", nextCheckAt: new Date(now.getTime() + 24 * 60 * 60_000), revision: { increment: 1 }, claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null } });
      return { outcome: updated.count === 1 ? "QUARANTINED" : "FENCED", errorCode: "CHECKOUT_SUBSCRIPTION_MISMATCH" };
    }
    const result = await applyProviderSubscriptionObservation(tx, { reservation: staged.reservation!, external, observedAt: staged.work!.observedAt, observationId: `checkout:${staged.work!.record.id}:${staged.work!.record.revision}`, guard: (guardTx, now) => claimIsCurrent(guardTx, lease, staged.work!, now) });
    if (result.outcome === "FENCED") return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
    const now = await fencedClock(tx, lease);
    if (!now) return { outcome: "FENCED", errorCode: "CLAIM_FENCED" };
    const terminal = result.outcome === "APPLIED" ? "RECONCILED" : result.outcome === "QUARANTINED" ? "QUARANTINED" : "FAILED";
    const updated = await tx.billingCheckoutAttempt.updateMany({ where: { ...exactClaimWhere(staged.work!), claimExpiresAt: { gt: now }, revision: staged.work!.record.revision }, data: { status: terminal, reconciledAt: terminal === "RECONCILED" ? now : null, lastErrorCode: result.errorCode ?? (terminal === "FAILED" ? "OBSERVATION_STALE" : null), nextCheckAt: new Date(now.getTime() + (terminal === "FAILED" ? 5_000 : 24 * 60 * 60_000)), revision: { increment: 1 }, claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null } });
    if (updated.count !== 1) throw new Error("Checkout finalization lost its fence");
    return { outcome: result.outcome, errorCode: result.errorCode };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function startWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string): Promise<boolean> {
  const rows = await database.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    WITH "clock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    INSERT INTO "WorkerRun" ("name", "lastRunId", "lastHolderId", "lastFencingToken", "state", "lastStartedAt", "lastErrorCode", "lastSummary", "createdAt", "updatedAt")
    SELECT ${lease.name}, ${runId}::uuid, ${lease.holderId}, ${lease.fencingToken}, 'RUNNING'::"WorkerRunState", "now", NULL, NULL, "now", "now"
    FROM "clock" WHERE EXISTS (SELECT 1 FROM "WorkerLease" WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "clock"."now")
    ON CONFLICT ("name") DO UPDATE SET "lastRunId" = EXCLUDED."lastRunId", "lastHolderId" = EXCLUDED."lastHolderId", "lastFencingToken" = EXCLUDED."lastFencingToken", "state" = EXCLUDED."state", "lastStartedAt" = EXCLUDED."lastStartedAt", "lastErrorCode" = NULL, "lastSummary" = NULL, "updatedAt" = EXCLUDED."updatedAt"
    RETURNING "name"
  `);
  return rows.length === 1;
}

async function finishWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string, summary: BillingWorkerSummary): Promise<boolean> {
  const state = summary.state === "SUCCEEDED" ? "SUCCEEDED" : summary.state === "INTERRUPTED" ? "INTERRUPTED" : "FAILED";
  const errorCode = state === "FAILED" ? [...summary.errors.keys()].sort()[0] ?? "WORKER_FAILED" : null;
  const json = toBillingWorkerJsonSummary(summary) as Prisma.InputJsonValue;
  const rows = await database.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    WITH "clock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    UPDATE "WorkerRun" AS "run" SET
      "state" = ${state}::"WorkerRunState",
      "lastCompletedAt" = "clock"."now",
      "lastHealthyCheckAt" = CASE WHEN ${state} = 'SUCCEEDED' THEN "clock"."now" ELSE "run"."lastHealthyCheckAt" END,
      "lastHealthyApplyAt" = CASE WHEN ${state} = 'SUCCEEDED' AND ${summary.mode} = 'apply' THEN "clock"."now" ELSE "run"."lastHealthyApplyAt" END,
      "lastInterruptedAt" = CASE WHEN ${state} = 'INTERRUPTED' THEN "clock"."now" ELSE "run"."lastInterruptedAt" END,
      "lastErrorCode" = ${errorCode}, "lastSummary" = ${json}, "updatedAt" = "clock"."now"
    FROM "clock"
    WHERE "run"."name" = ${lease.name} AND "run"."lastRunId" = ${runId}::uuid AND "run"."lastHolderId" = ${lease.holderId} AND "run"."lastFencingToken" = ${lease.fencingToken}
      AND EXISTS (SELECT 1 FROM "WorkerLease" WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "clock"."now")
    RETURNING "run"."name"
  `);
  return rows.length === 1;
}

async function dryRunCounts(database: PrismaClient, full: boolean, providerName: string): Promise<{ receipts: number; checkouts: number; subscriptions: number }> {
  const [clock] = await database.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!(clock?.now instanceof Date) || Number.isNaN(clock.now.getTime())) throw new Error("PostgreSQL returned an invalid billing clock");
  const now = clock.now;
  const [receipts, checkouts, subscriptions] = await Promise.all([
    database.paymentWebhookReceipt.count({ where: { status: { in: ["PENDING", "FAILED"] }, nextReconcileAt: { lte: now } } }),
    database.billingCheckoutAttempt.count({ where: { status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED"] }, nextCheckAt: { lte: now } } }),
    database.subscription.count({ where: { provider: providerName, providerSubscriptionId: { not: null }, ...(!full ? { nextReconcileAt: { lte: now } } : {}) } }),
  ]);
  return { receipts, checkouts, subscriptions };
}

async function executeBillingReconciliationWorker(options: BillingReconciliationWorkerOptions): Promise<BillingWorkerSummary> {
  const database = options.database ?? prisma;
  const provider = options.provider ?? getPaymentProvider();
  const workerName = options.workerName ?? "billing-reconciliation";
  const holderId = options.holderId ?? createWorkerHolderId();
  const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const claimTtlMs = options.claimTtlMs ?? DEFAULT_CLAIM_TTL_MS;
  const maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
  const providerTimeout = options.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  validateOption("leaseTtlMs", leaseTtlMs, MAX_OPTION_TTL_MS);
  validateOption("claimTtlMs", claimTtlMs, MAX_OPTION_TTL_MS);
  validateOption("providerTimeoutMs", providerTimeout, MAX_OPTION_TTL_MS);
  validateOption("maxRecords", maxRecords, 10_000);
  if (!["stripe-compatible", "razorpay", "mock"].includes(provider.name)) throw new ApiError(503, "PROVIDER_ERROR", "Billing reconciliation provider is unavailable");

  const summary = mutableSummary(options.mode);
  let lease = await acquireWorkerLease(workerName, holderId, leaseTtlMs, database);
  if (!lease) {
    summary.state = "OVERLAP";
    return freezeSummary(summary);
  }
  summary.leaseAcquired = true;
  summary.fencingToken = lease.fencingToken;
  const runId = randomUUID();
  if (!(await startWorkerRun(database, lease, runId))) {
    await releaseWorkerLease(lease, database);
    incrementError(summary, "RUN_START_FENCED");
    return freezeSummary(summary);
  }
  try {
    if (options.mode === "dry-run") {
      const counts = await dryRunCounts(database, options.full ?? false, provider.name);
      summary.receiptsChecked = Math.min(counts.receipts, maxRecords);
      summary.checkoutsChecked = Math.min(counts.checkouts, Math.max(0, maxRecords - summary.receiptsChecked));
      summary.subscriptionsChecked = Math.min(counts.subscriptions, Math.max(0, maxRecords - summary.receiptsChecked - summary.checkoutsChecked));
      summary.pending = counts.receipts + counts.checkouts + counts.subscriptions;
      summary.continuationRequired = summary.pending > maxRecords;
      summary.state = "SUCCEEDED";
    } else {
      while (summary.receiptsChecked + summary.checkoutsChecked + summary.subscriptionsChecked < maxRecords) {
        if (options.signal?.aborted) {
          summary.state = "INTERRUPTED";
          break;
        }
        const renewed = await renewWorkerLease(lease, leaseTtlMs, database);
        if (!renewed) {
          summary.state = "INTERRUPTED";
          incrementError(summary, "LEASE_LOST");
          break;
        }
        lease = renewed;
        const work = await claimNextBillingWork(database, lease, claimTtlMs, options.full ?? false, provider.name);
        if (work === "FENCED") {
          summary.state = "INTERRUPTED";
          incrementError(summary, "LEASE_LOST");
          break;
        }
        if (!work) {
          summary.state = "SUCCEEDED";
          break;
        }
        if (work.kind === "WEBHOOK") summary.receiptsChecked += 1;
        if (work.kind === "CHECKOUT") summary.checkoutsChecked += 1;
        if (work.kind === "SUBSCRIPTION") summary.subscriptionsChecked += 1;
        let result: { outcome: string; errorCode?: string };
        try {
          result = work.kind === "WEBHOOK"
            ? await processReceipt(database, provider, lease, work, providerTimeout, options.signal)
            : work.kind === "CHECKOUT"
              ? await processCheckout(database, provider, lease, work, providerTimeout, options.signal)
              : await processSubscription(database, provider, lease, work, providerTimeout, options.signal);
        } catch (error) {
          const attempt = work.kind === "SUBSCRIPTION" ? 1 : work.record.attemptCount + 1;
          const failure = classifyBillingFailure(error, attempt);
          const outcome = await finalizeFailure(database, lease, work, failure).catch(() => "FENCED" as const);
          result = { outcome, errorCode: outcome === "FENCED" ? "FINALIZE_FENCED" : failure.code };
        }
        recordResult(summary, result.outcome, result.errorCode);
        if (result.outcome === "FENCED") {
          summary.state = "INTERRUPTED";
          break;
        }
      }
      if (summary.state === "FAILED") summary.state = options.signal?.aborted ? "INTERRUPTED" : "SUCCEEDED";
      summary.continuationRequired = summary.receiptsChecked + summary.checkoutsChecked + summary.subscriptionsChecked >= maxRecords;
    }
  } catch {
    summary.state = options.signal?.aborted ? "INTERRUPTED" : "FAILED";
    incrementError(summary, "WORKER_FAILURE");
  } finally {
    const final = freezeSummary(summary);
    await finishWorkerRun(database, lease, runId, final).catch(() => false);
    await releaseWorkerLease(lease, database).catch(() => false);
  }
  return freezeSummary(summary);
}

export async function runBillingReconciliationWorker(options: BillingReconciliationWorkerOptions): Promise<BillingWorkerSummary> {
  return measureWorkerRun("billing-reconciliation", () => executeBillingReconciliationWorker(options));
}
