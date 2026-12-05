import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { ApiError } from "@/lib/http/errors";
import { executeModeratedMutation } from "@/server/services/moderated-mutation-service";

function evaluation(decision: "ALLOW" | "FLAG" | "HOLD") {
  return {
    actorId: "user_1",
    surface: "MESSAGE" as const,
    sourceId: "message_1",
    contentHash: "a".repeat(64),
    decision,
    labels: decision === "ALLOW" ? [] : ["spam"],
    confidence: 0.9,
    provider: "test",
    model: "test-v1",
    providerRequestId: "request_1",
    durationMs: 4,
    attempts: 1,
    evaluatedAt: new Date("2026-09-30T00:00:00.000Z"),
  };
}

function database() {
  const tx = {
    $queryRaw: vi.fn<(query: Prisma.Sql) => Promise<{ locked: boolean }[]>>().mockResolvedValue([{ locked: true }]),
    moderationCheck: { create: vi.fn(async ({ data }) => ({ id: "check_1", ...data })) },
    moderationReview: {
      findFirst: vi.fn(async (): Promise<{ id: string } | null> => null),
      create: vi.fn(async ({ data }) => ({ id: "review_1", ...data })),
    },
    moderationEvidence: { create: vi.fn(async ({ data }) => ({ id: "evidence_1", ...data })) },
  };
  return { tx, db: { $transaction: vi.fn(async (work) => work(tx)) } };
}

describe("atomic moderated mutations", () => {
  it("evaluates before opening the transaction and commits ALLOW with authorization recheck", async () => {
    const sequence: string[] = [];
    const { tx, db } = database();
    const authorize = vi.fn(async () => { sequence.push("authorize"); });
    const publish = vi.fn(async () => { sequence.push("publish"); return { id: "message_1" }; });

    const result = await executeModeratedMutation({
      database: db,
      evaluate: async () => { sequence.push("evaluate"); return evaluation("ALLOW"); },
      subject: { type: "MESSAGE", id: "message_1" },
      authorize,
      publish,
    });

    expect(result).toEqual({ id: "message_1" });
    expect(sequence).toEqual(["evaluate", "authorize", "publish"]);
    expect(tx.moderationCheck.create).toHaveBeenCalledTimes(1);
    expect(tx.moderationReview.create).not.toHaveBeenCalled();
  });

  it("publishes FLAG and creates the review atomically", async () => {
    const { tx, db } = database();
    await executeModeratedMutation({
      database: db,
      evaluate: async () => evaluation("FLAG"),
      subject: { type: "MESSAGE", id: "message_1" },
      authorize: vi.fn(),
      publish: vi.fn(async () => ({ id: "message_1" })),
    });
    expect(tx.moderationReview.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ checkId: "check_1", subjectType: "MESSAGE", subjectId: "message_1", status: "OPEN" }),
    }));
  });

  it("reauthorizes and persists HOLD quarantine in a short transaction but never publishes", async () => {
    const { tx, db } = database();
    const authorize = vi.fn();
    const publish = vi.fn();
    const error = await executeModeratedMutation({
      database: db,
      evaluate: async () => evaluation("HOLD"),
      subject: { type: "MESSAGE", id: "message_1" },
      authorize,
      publish,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, code: "CONTENT_HELD" });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    expect(tx.moderationCheck.create).toHaveBeenCalledTimes(1);
    expect(tx.moderationReview.create).toHaveBeenCalledTimes(1);
  });

  it("does not persist a HOLD review when authorization changed during provider latency", async () => {
    const { tx, db } = database();
    await expect(executeModeratedMutation({
      database: db,
      evaluate: async () => evaluation("HOLD"),
      subject: { type: "MESSAGE", id: "message_1" },
      authorize: vi.fn(async () => { throw new ApiError(404, "NOT_FOUND", "Not found"); }),
      publish: vi.fn(),
    })).rejects.toMatchObject({ status: 404 });
    expect(tx.moderationCheck.create).not.toHaveBeenCalled();
  });

  it("serializes review creation by exact typed subject before reusing an open case", async () => {
    const { tx, db } = database();
    tx.moderationReview.findFirst.mockResolvedValueOnce({ id: "existing_review" });
    await executeModeratedMutation({
      database: db,
      evaluate: async () => evaluation("FLAG"),
      subject: { type: "MESSAGE", id: "message_1" },
      authorize: vi.fn(),
      publish: vi.fn(async () => ({ id: "message_1" })),
    });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const lockQuery = tx.$queryRaw.mock.calls[0]![0];
    expect(lockQuery.sql).toContain('SELECT true AS "locked"');
    expect(lockQuery.sql).toContain("FROM pg_advisory_xact_lock(hashtextextended(");
    expect(lockQuery.values).toEqual(["MESSAGE:message_1"]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.moderationReview.findFirst.mock.invocationCallOrder[0]!);
    expect(tx.moderationReview.create).not.toHaveBeenCalled();
  });

  it("does not open a transaction when provider evaluation fails", async () => {
    const { db } = database();
    await expect(executeModeratedMutation({
      database: db,
      evaluate: async () => { throw new ApiError(503, "PROVIDER_ERROR", "Unavailable"); },
      subject: { type: "MESSAGE", id: "message_1" },
      authorize: vi.fn(),
      publish: vi.fn(),
    })).rejects.toMatchObject({ status: 503 });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
