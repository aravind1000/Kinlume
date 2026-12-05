import { describe, expect, it, vi } from "vitest";
import { readTypingProjection, setTypingSignal } from "@/server/services/typing-signal-service";
import { typingSchema } from "@/lib/validation/messaging";

const now = new Date("2026-09-30T09:00:00.000Z");

function conversation(kind = "DIRECT") {
  return {
    id: "conversation_1",
    kind,
    status: "ACTIVE",
    anonymousExpiresAt: kind === "ANONYMOUS" ? new Date(now.getTime() + 60_000) : null,
    identityRevealedAt: null,
    connection: kind === "DIRECT" ? { status: "ACTIVE" } : null,
    anonymousIntroduction: kind === "ANONYMOUS" ? { status: "ACCEPTED" } : null,
    circle: null,
    event: null,
    constellation: null,
    participants: [
      { userId: "viewer_1", status: "ACTIVE", anonymousLabel: "North Star", user: { status: "ACTIVE", emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, profile: { firstName: "Viewer" } } },
      { userId: "peer_1", status: "ACTIVE", anonymousLabel: "Blue Comet", user: { status: "ACTIVE", emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, profile: { firstName: "Priya" } } },
    ],
  };
}

function database(input: { record?: ReturnType<typeof conversation> | null; signals?: unknown[]; blocked?: number; unsafe?: number } = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ now }]),
    conversationParticipant: {
      findFirst: vi.fn().mockResolvedValue(input.record === null ? null : { conversation: input.record ?? conversation() }),
    },
    block: { count: vi.fn().mockResolvedValue(input.blocked ?? 0) },
    report: { count: vi.fn().mockResolvedValue(input.unsafe ?? 0) },
    ephemeralSignal: {
      create: vi.fn().mockResolvedValue({ sequence: 1n }),
      findMany: vi.fn().mockResolvedValue(input.signals ?? []),
    },
  };
  return {
    tx,
    database: { $transaction: vi.fn(async (operation: (value: typeof tx) => Promise<unknown>) => operation(tx)) },
  };
}

describe("ephemeral typing signals", () => {
  it("requires a random per-tab client instance key on the public mutation", () => {
    expect(typingSchema.safeParse({ typing: true }).success).toBe(false);
    expect(typingSchema.safeParse({
      typing: true,
      clientInstanceKey: "97ad9445-b166-48f1-a059-73f15fd17ef1",
    }).success).toBe(true);
  });

  it.each([true, false])("appends a ten-second %s signal keyed to one browser tab", async (typing) => {
    const fixture = database();
    await expect(setTypingSignal("viewer_1", "conversation_1", {
      typing,
      clientInstanceKey: "97ad9445-b166-48f1-a059-73f15fd17ef1",
    }, fixture.database as never)).resolves.toMatchObject({ typing, expiresInSeconds: 10 });

    expect(fixture.tx.ephemeralSignal.create).toHaveBeenCalledWith({ data: {
      conversationId: "conversation_1",
      actorId: "viewer_1",
      clientInstanceKey: "97ad9445-b166-48f1-a059-73f15fd17ef1",
      typing,
      createdAt: now,
      expiresAt: new Date("2026-09-30T09:00:10.000Z"),
    } });
  });

  it("rejects an invalid client instance key before touching the database", async () => {
    const fixture = database();
    await expect(setTypingSignal("viewer_1", "conversation_1", {
      typing: true,
      clientInstanceKey: "shared-tab",
    }, fixture.database as never)).rejects.toMatchObject({ status: 400 });
    expect(fixture.database.$transaction).not.toHaveBeenCalled();
  });

  it("keeps another tab typing when this tab writes a false tombstone", async () => {
    const fixture = database({ signals: [
      { sequence: 1n, actorId: "peer_1", clientInstanceKey: "tab-a", typing: true },
      { sequence: 2n, actorId: "peer_1", clientInstanceKey: "tab-b", typing: true },
      { sequence: 3n, actorId: "peer_1", clientInstanceKey: "tab-a", typing: false },
    ] });
    const result = await readTypingProjection("viewer_1", "conversation_1", fixture.database as never);
    expect(result).toEqual({
      authorized: true,
      highWaterSequence: 3n,
      indicators: [{ key: "peer_1", label: "Priya", typing: true }],
    });
  });

  it("projects only an anonymous label before mutual reveal", async () => {
    const fixture = database({
      record: conversation("ANONYMOUS"),
      signals: [{ sequence: 4n, actorId: "peer_1", clientInstanceKey: "tab-a", typing: true }],
    });
    const result = await readTypingProjection("viewer_1", "conversation_1", fixture.database as never);
    expect(result).toEqual({
      authorized: true,
      highWaterSequence: 4n,
      indicators: [{ key: "anonymous:Blue Comet", label: "Blue Comet", typing: true }],
    });
    expect(JSON.stringify(result.indicators)).not.toContain("peer_1");
  });

  it.each([
    ["removed membership", { record: null }],
    ["new block", { blocked: 1 }],
    ["new unsafe report", { unsafe: 1 }],
  ])("fails closed after %s", async (_label, options) => {
    const fixture = database(options as never);
    await expect(readTypingProjection("viewer_1", "conversation_1", fixture.database as never)).resolves.toEqual({
      authorized: false,
      highWaterSequence: 0n,
      indicators: [],
    });
    expect(fixture.tx.ephemeralSignal.findMany).not.toHaveBeenCalled();
  });

  it("rechecks actor eligibility and omits a suspended peer from every projection", async () => {
    const viewerRevoked = conversation();
    viewerRevoked.participants[0]!.user.status = "SUSPENDED";
    const revokedFixture = database({ record: viewerRevoked });
    await expect(readTypingProjection("viewer_1", "conversation_1", revokedFixture.database as never)).resolves.toEqual({
      authorized: false,
      highWaterSequence: 0n,
      indicators: [],
    });
    await expect(setTypingSignal("viewer_1", "conversation_1", {
      typing: true,
      clientInstanceKey: "97ad9445-b166-48f1-a059-73f15fd17ef1",
    }, revokedFixture.database as never)).rejects.toMatchObject({ status: 404 });

    const peerRevoked = conversation();
    peerRevoked.participants[1]!.user.status = "SUSPENDED";
    const peerFixture = database({
      record: peerRevoked,
      signals: [{ sequence: 1n, actorId: "peer_1", clientInstanceKey: "tab-a", typing: true }],
    });
    await expect(readTypingProjection("viewer_1", "conversation_1", peerFixture.database as never)).resolves.toEqual({
      authorized: true,
      highWaterSequence: 1n,
      indicators: [],
    });
  });
});
