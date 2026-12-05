import { z } from "zod";

export const OPERATIONS_QUEUE_KINDS = ["EMAIL_JOBS", "EMAIL_DISPATCHES", "BILLING_CHECKOUTS", "BILLING_WEBHOOKS", "BILLING_SUBSCRIPTIONS", "MODERATION_REVIEWS", "MODERATION_APPEALS", "STORAGE_DELETION"] as const;
export const OPERATIONS_WORKER_KINDS = ["EMAIL_DELIVERY", "BILLING_RECONCILIATION", "ACCOUNT_CLEANUP", "STORAGE_CLEANUP", "MODERATION_EXPIRY", "MEDIA_RECONCILIATION"] as const;
export const OPERATIONS_AGE_BUCKETS = ["NONE", "UNDER_5M", "5M_TO_15M", "15M_TO_1H", "1H_TO_24H", "OVER_24H"] as const;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const age = z.enum(OPERATIONS_AGE_BUCKETS);

/** Shared, closed response contract. No free-form operational strings enter the UI. */
export const operationsHealthSchema = z.object({
  version: z.literal(1),
  readiness: z.object({ database: z.literal("UP"), migrations: z.enum(["CURRENT", "UNAVAILABLE"]), schema: z.literal("NOT_CHECKED") }).strict(),
  queues: z.array(z.object({
    kind: z.enum(OPERATIONS_QUEUE_KINDS), pending: count, due: count, deadLetters: count, oldestDueAge: age,
  }).strict()).length(OPERATIONS_QUEUE_KINDS.length).refine((rows) => new Set(rows.map((row) => row.kind)).size === OPERATIONS_QUEUE_KINDS.length),
  events: z.object({ retained: count, expired: count, oldestExpiredAge: age, deliveryLag: z.literal("NOT_MEASURED") }).strict(),
  workers: z.array(z.object({
    kind: z.enum(OPERATIONS_WORKER_KINDS),
    state: z.enum(["NOT_RUN", "IDLE", "RUNNING", "SUCCEEDED", "FAILED", "INTERRUPTED"]),
    lease: z.enum(["NONE", "ACTIVE", "EXPIRED"]), lastHealthyAge: age,
  }).strict()).length(OPERATIONS_WORKER_KINDS.length).refine((rows) => new Set(rows.map((row) => row.kind)).size === OPERATIONS_WORKER_KINDS.length),
}).strict();

export type OperationsHealth = z.infer<typeof operationsHealthSchema>;
export type OperationsAgeBucket = (typeof OPERATIONS_AGE_BUCKETS)[number];
