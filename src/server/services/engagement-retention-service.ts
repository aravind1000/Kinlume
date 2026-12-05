import { prisma } from "@/lib/db/prisma";

const TERMINAL_EMAIL_JOB_STATUSES = ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const TERMINAL_EMAIL_DISPATCH_STATUSES = ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 1_000;

export type EngagementRetentionResult = Readonly<{
  engagementEventsDeleted: number;
  ephemeralSignalsDeleted: number;
  emailJobsErased: number;
  emailDispatchesErased: number;
}>;

/**
 * Performs one bounded maintenance pass. Callers can repeat passes until every
 * count is below their requested batch size. The Task 3 worker is responsible
 * for scheduling this function while holding its maintenance lease.
 */
export async function cleanupExpiredEngagementData(options: {
  now?: Date;
  batchSize?: number;
} = {}): Promise<EngagementRetentionResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (Number.isNaN(now.getTime())) throw new Error("Retention cleanup date is invalid");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
    throw new Error(`Retention cleanup batch size must be between 1 and ${MAX_BATCH_SIZE}`);
  }

  return prisma.$transaction(async (tx) => {
    const [eventRows, signalRows, jobRows, dispatchRows] = await Promise.all([
      tx.engagementEvent.findMany({
        where: { expiresAt: { lte: now } },
        orderBy: { sequence: "asc" },
        take: batchSize,
        select: { sequence: true },
      }),
      tx.ephemeralSignal.findMany({
        where: { expiresAt: { lte: now } },
        orderBy: { sequence: "asc" },
        take: batchSize,
        select: { sequence: true },
      }),
      tx.emailJob.findMany({
        where: {
          status: { in: [...TERMINAL_EMAIL_JOB_STATUSES] },
          sensitiveDataExpiresAt: { lte: now },
        },
        orderBy: [{ sensitiveDataExpiresAt: "asc" }, { id: "asc" }],
        take: batchSize,
        select: { id: true },
      }),
      tx.emailDispatch.findMany({
        where: {
          status: { in: [...TERMINAL_EMAIL_DISPATCH_STATUSES] },
          sensitiveDataExpiresAt: { lte: now },
        },
        orderBy: [{ sensitiveDataExpiresAt: "asc" }, { id: "asc" }],
        take: batchSize,
        select: { id: true },
      }),
    ]);

    const events = eventRows.length > 0
      ? await tx.engagementEvent.deleteMany({ where: { sequence: { in: eventRows.map(({ sequence }) => sequence) } } })
      : { count: 0 };
    const signals = signalRows.length > 0
      ? await tx.ephemeralSignal.deleteMany({ where: { sequence: { in: signalRows.map(({ sequence }) => sequence) } } })
      : { count: 0 };
    const jobs = jobRows.length > 0
      ? await tx.emailJob.updateMany({
        where: { id: { in: jobRows.map(({ id }) => id) }, status: { in: [...TERMINAL_EMAIL_JOB_STATUSES] } },
        data: { encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
      })
      : { count: 0 };
    const dispatches = dispatchRows.length > 0
      ? await tx.emailDispatch.updateMany({
        where: { id: { in: dispatchRows.map(({ id }) => id) }, status: { in: [...TERMINAL_EMAIL_DISPATCH_STATUSES] } },
        data: { encryptedMessage: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
      })
      : { count: 0 };

    return {
      engagementEventsDeleted: events.count,
      ephemeralSignalsDeleted: signals.count,
      emailJobsErased: jobs.count,
      emailDispatchesErased: dispatches.count,
    };
  });
}
