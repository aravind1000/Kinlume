import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEventStreamHttpResponse,
  encodeEventStreamFrame,
  openEventStreamConnection,
  type EventStreamDependencies,
  type EventStreamRow,
} from "@/server/services/event-stream-service";

const startedAt = new Date("2026-09-30T04:00:00.000Z");
const connectionId = "eeae4492-40d1-4df7-95ef-f7e7e4a988f2";

function row(sequence: number, overrides: Partial<EventStreamRow> = {}): EventStreamRow {
  return {
    sequence: BigInt(sequence),
    id: `event-${sequence}`,
    eventType: "CONNECTION_REQUESTED",
    sourceType: "CONNECTION_REQUEST",
    sourceId: `request-${sequence}`,
    actorId: "actor-1",
    payload: {},
    occurredAt: new Date(startedAt.getTime() + sequence),
    ...overrides,
  };
}

function dependencies(options: {
  highWater?: bigint;
  deletedThrough?: bigint;
  cursorSequence?: bigint;
  rows?: EventStreamRow[];
  authorized?: string[];
  clocks?: Date[];
  typingProjections?: Array<{
    authorized: boolean;
    highWaterSequence: bigint;
    indicators: Array<{ key: string; label: string; typing: true }>;
  }>;
} = {}) {
  const rows = options.rows ?? [];
  let clockIndex = 0;
  const deps: EventStreamDependencies = {
    now: vi.fn().mockImplementation(async () => options.clocks?.[clockIndex++] ?? startedAt),
    highWater: vi.fn().mockResolvedValue(options.highWater ?? 10n),
    deletedThrough: vi.fn().mockResolvedValue(options.deletedThrough ?? 0n),
    hasActiveAccess: vi.fn().mockResolvedValue(true),
    fetchEvents: vi.fn().mockImplementation(async ({ after, take }) => rows.filter((item) => item.sequence > after).slice(0, take)),
    authorizeEvents: vi.fn().mockImplementation(async () => new Set(options.authorized ?? [])),
    acquireLease: vi.fn().mockResolvedValue(undefined),
    renewLease: vi.fn().mockResolvedValue(true),
    releaseLease: vi.fn().mockResolvedValue(undefined),
    createCursor: vi.fn().mockImplementation(async ({ sequence }) => `cursor:${sequence}`),
    readCursor: vi.fn().mockResolvedValue({ sequence: options.cursorSequence ?? 0n }),
    readTypingProjection: options.typingProjections
      ? vi.fn().mockImplementation(async () => options.typingProjections!.shift() ?? {
        authorized: true,
        highWaterSequence: 0n,
        indicators: [],
      })
      : undefined,
  };
  return deps;
}

const openInput = {
  connectionId,
  userId: "user-1",
  sessionId: "session-1",
  ipKey: "c".repeat(64),
  scope: "engagement:v1",
};

describe("event stream initialization", () => {
  it("snapshots the current high-water and emits an opaque INITIAL reset on a first connection", async () => {
    const deps = dependencies({ highWater: 42n });
    const stream = await openEventStreamConnection(openInput, deps);

    expect(stream.initialFrames).toEqual([{
      event: "reset",
      id: "cursor:42",
      data: '{"reason":"INITIAL"}',
    }]);
    expect(stream.currentSequence()).toBe(42n);
    expect(deps.acquireLease).toHaveBeenCalledOnce();
  });

  it("resets a retention-stale cursor to current high-water instead of the oldest retained row", async () => {
    const deps = dependencies({ highWater: 90n, deletedThrough: 12n, cursorSequence: 11n });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-old" }, deps);
    expect(stream.initialFrames).toEqual([{
      event: "reset",
      id: "cursor:90",
      data: '{"reason":"RETENTION"}',
    }]);
    expect(stream.currentSequence()).toBe(90n);
  });

  it("resumes an exact cursor without a reset and passes current user/scope/high-water into validation", async () => {
    const deps = dependencies({ highWater: 90n, deletedThrough: 12n, cursorSequence: 12n });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-current" }, deps);
    expect(stream.initialFrames).toEqual([]);
    expect(stream.currentSequence()).toBe(12n);
    expect(deps.readCursor).toHaveBeenCalledWith("opaque-current", {
      userId: "user-1",
      scope: "engagement:v1",
      now: startedAt,
      highWaterSequence: 90n,
    });
  });

  it("authorizes an optional typing scope before leasing and emits no identity-bearing fields", async () => {
    const deps = dependencies({ typingProjections: [{
      authorized: true,
      highWaterSequence: 3n,
      indicators: [{ key: "anonymous:Blue Comet", label: "Blue Comet", typing: true }],
    }] });
    const stream = await openEventStreamConnection({ ...openInput, conversationId: "conversation_1" }, deps);
    expect(stream.initialFrames).toContainEqual({
      event: "typing.changed",
      data: '{"label":"Blue Comet","typing":true}',
    });
    expect(JSON.stringify(stream.initialFrames)).not.toContain("anonymous:");
    expect(deps.acquireLease).toHaveBeenCalledOnce();
  });

  it("rejects an inaccessible typing scope before acquiring a lease", async () => {
    const deps = dependencies({ typingProjections: [{ authorized: false, highWaterSequence: 0n, indicators: [] }] });
    await expect(openEventStreamConnection({ ...openInput, conversationId: "conversation_1" }, deps))
      .rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(deps.acquireLease).not.toHaveBeenCalled();
  });
});

describe("event stream polling", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("advances across 101 unauthorized rows without revealing their count or metadata", async () => {
    const hiddenRows = Array.from({ length: 101 }, (_, index) => row(index + 1));
    const deps = dependencies({ highWater: 101n, cursorSequence: 0n, rows: hiddenRows, authorized: [] });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-zero" }, deps);

    const frames = await stream.poll();

    expect(frames).toEqual([{ event: "cursor", id: "cursor:101", data: "{}" }]);
    expect(JSON.stringify(frames)).not.toMatch(/request-|actor-|eventType|sourceType|101 unauthorized/);
    expect(deps.fetchEvents).toHaveBeenCalledTimes(2);
    expect(deps.fetchEvents).toHaveBeenNthCalledWith(1, { userId: "user-1", after: 0n, take: 100 });
    expect(deps.fetchEvents).toHaveBeenNthCalledWith(2, { userId: "user-1", after: 100n, take: 100 });
  });

  it("emits minimized authorized invalidations and a cursor after a hidden trailing row", async () => {
    const rows = [row(2), row(3, { eventType: "UNKNOWN", sourceType: "UNKNOWN" })];
    const deps = dependencies({ highWater: 3n, cursorSequence: 1n, rows, authorized: ["event-2", "event-3"] });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-one" }, deps);

    expect(await stream.poll()).toEqual([
      { event: "connections.changed", id: "cursor:2", data: '{"id":"event-2"}' },
      { event: "cursor", id: "cursor:3", data: "{}" },
    ]);
  });

  it("emits a fixed-cadence cursor heartbeat even when no rows exist", async () => {
    const deps = dependencies({
      cursorSequence: 10n,
      clocks: [startedAt, new Date(startedAt.getTime() + 15_000)],
    });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-ten" }, deps);
    expect(await stream.poll()).toEqual([{ event: "cursor", id: "cursor:10", data: "{}" }]);
  });

  it("revalidates access before projection and closes generically with idempotent cleanup", async () => {
    const deps = dependencies({ cursorSequence: 10n });
    vi.mocked(deps.hasActiveAccess).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-ten" }, deps);

    expect(await stream.poll()).toEqual([{ event: "close", id: "cursor:10", data: "{}" }]);
    expect(deps.fetchEvents).not.toHaveBeenCalled();
    expect(deps.releaseLease).toHaveBeenCalledOnce();
    await stream.close();
    await stream.close();
    expect(deps.releaseLease).toHaveBeenCalledOnce();
  });

  it("closes at the bounded lifetime after access and lease revalidation", async () => {
    const deps = dependencies({
      cursorSequence: 10n,
      clocks: [startedAt, new Date(startedAt.getTime() + 55_000)],
    });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-ten" }, deps);
    expect(await stream.poll()).toEqual([{ event: "close", id: "cursor:10", data: "{}" }]);
    expect(deps.renewLease).toHaveBeenCalledOnce();
    expect(deps.releaseLease).toHaveBeenCalledOnce();
  });

  it("diffs expiring typing state without placing ephemeral sequences in durable IDs", async () => {
    const deps = dependencies({
      cursorSequence: 10n,
      typingProjections: [
        { authorized: true, highWaterSequence: 1n, indicators: [{ key: "peer", label: "Priya", typing: true }] },
        { authorized: true, highWaterSequence: 1n, indicators: [{ key: "peer", label: "Priya", typing: true }] },
        { authorized: true, highWaterSequence: 2n, indicators: [] },
      ],
    });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-ten", conversationId: "conversation_1" }, deps);
    expect(await stream.poll()).toEqual([]);
    expect(await stream.poll()).toEqual([{
      event: "typing.changed",
      data: '{"label":"Priya","typing":false}',
    }]);
  });

  it("clears typing generically when conversation authorization is revoked", async () => {
    const deps = dependencies({
      cursorSequence: 10n,
      typingProjections: [
        { authorized: true, highWaterSequence: 1n, indicators: [{ key: "anonymous:Blue Comet", label: "Blue Comet", typing: true }] },
        { authorized: false, highWaterSequence: 0n, indicators: [] },
      ],
    });
    const stream = await openEventStreamConnection({ ...openInput, cursorToken: "opaque-ten", conversationId: "conversation_1" }, deps);
    expect(await stream.poll()).toEqual([{ event: "typing.changed", data: '{"typing":false}' }]);
  });
});

describe("event stream transport", () => {
  it("uses the fixed no-buffering response contract and bounded SSE serialization", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const response = createEventStreamHttpResponse({
      connection: {
        initialFrames: [{ event: "reset", id: "opaque-cursor", data: '{"reason":"INITIAL"}' }],
        poll: vi.fn().mockResolvedValue([]),
        close,
        currentSequence: () => 1n,
      },
      signal: new AbortController().signal,
      scheduler: { schedule: vi.fn().mockReturnValue(1), cancel: vi.fn() },
    });

    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-cache, no-store, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe(
      "event: reset\nid: opaque-cursor\ndata: {\"reason\":\"INITIAL\"}\n\n",
    );
    await reader.cancel();
    expect(close).toHaveBeenCalledOnce();
  });

  it("polls sequentially, sends the expected close frame, and cancels its timer", async () => {
    const scheduled: Array<() => void> = [];
    const cancel = vi.fn();
    const close = vi.fn().mockResolvedValue(undefined);
    const poll = vi.fn().mockResolvedValue([{ event: "close", id: "cursor:end", data: "{}" }]);
    const response = createEventStreamHttpResponse({
      connection: { initialFrames: [], poll, close, currentSequence: () => 1n },
      signal: new AbortController().signal,
      scheduler: {
        schedule: (callback: () => void) => { scheduled.push(callback); return scheduled.length; },
        cancel,
      },
    });
    const reader = response.body!.getReader();
    expect(scheduled).toHaveLength(1);
    scheduled.shift()!();
    const frame = await reader.read();
    expect(new TextDecoder().decode(frame.value)).toBe("event: close\nid: cursor:end\ndata: {}\n\n");
    expect((await reader.read()).done).toBe(true);
    expect(poll).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalled();
  });

  it("cleans up once when request abort and stream cancellation race", async () => {
    const abort = new AbortController();
    const close = vi.fn().mockResolvedValue(undefined);
    const onTerminal = vi.fn();
    const response = createEventStreamHttpResponse({
      connection: { initialFrames: [], poll: vi.fn().mockResolvedValue([]), close, currentSequence: () => 0n },
      signal: abort.signal,
      scheduler: { schedule: vi.fn().mockReturnValue(1), cancel: vi.fn() },
      onTerminal,
    });
    const reader = response.body!.getReader();
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
    expect(onTerminal).toHaveBeenCalledOnce();
  });

  it("honors a pre-aborted request before sending initial frames or scheduling work", async () => {
    const abort = new AbortController();
    abort.abort();
    const close = vi.fn().mockResolvedValue(undefined);
    const schedule = vi.fn();
    const response = createEventStreamHttpResponse({
      connection: {
        initialFrames: [{ event: "reset", id: "opaque-cursor", data: '{"reason":"INITIAL"}' }],
        poll: vi.fn().mockResolvedValue([]),
        close,
        currentSequence: () => 0n,
      },
      signal: abort.signal,
      scheduler: { schedule, cancel: vi.fn() },
    });

    expect(await response.body!.getReader().read()).toEqual({ done: true, value: undefined });
    expect(schedule).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects frame fields that could inject another SSE event", () => {
    expect(() => encodeEventStreamFrame({ event: "cursor\nevent: leaked", id: "safe", data: "{}" })).toThrow();
    expect(() => encodeEventStreamFrame({ event: "cursor", id: "bad\nid", data: "{}" })).toThrow();
    expect(() => encodeEventStreamFrame({ event: "cursor", id: "safe", data: "bad\ndata" })).toThrow();
  });
});
