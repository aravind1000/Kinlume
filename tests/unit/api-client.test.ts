import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, getApiAccessRecoveryPath, isPlanLimitError, NexusApiError } from "@/components/nexus/api-client";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("client request recovery", () => {
  it("preserves a server throttle deadline without automatically replaying requests", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ error: { code: "RATE_LIMITED", message: "Wait before retrying" } }, { status: 429, headers: { "Retry-After": "45" } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(apiRequest("/api/presence", { method: "POST" })).rejects.toMatchObject({ status: 429, retryAfterMs: 45_000 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("supports HTTP-date retry deadlines and ignores malformed or unbounded values", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T12:00:00Z"));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const [value, expected] of [["Wed, 30 Sep 2026 12:01:00 GMT", 60_000], ["-1", undefined], ["999999999999999999999", undefined], ["not-a-date", undefined]] as const) {
      fetcher.mockResolvedValueOnce(Response.json({ error: { code: "RATE_LIMITED", message: "Wait" } }, { status: 429, headers: { "Retry-After": value } }));
      await expect(apiRequest("/api/presence", { method: "POST" })).rejects.toMatchObject({ retryAfterMs: expected });
    }
  });

  it("routes only the exact legal-acceptance code to the acceptance surface", () => {
    expect(getApiAccessRecoveryPath(new NexusApiError("Accept current terms", 403, "LEGAL_ACCEPTANCE_REQUIRED"))).toBe("/legal-acceptance");
    expect(getApiAccessRecoveryPath(new NexusApiError("LEGAL_ACCEPTANCE_REQUIRED", 403, "FORBIDDEN"))).toBeNull();
    expect(getApiAccessRecoveryPath({ status: 403, code: "LEGAL_ACCEPTANCE_REQUIRED" })).toBeNull();
  });
  it("recognizes only the exact plan-limit API code", () => {
    expect(isPlanLimitError(new NexusApiError("Limit reached", 429, "PLAN_LIMIT_REACHED"))).toBe(true);
    expect(isPlanLimitError(new NexusApiError("Limit reached", 403, "FORBIDDEN"))).toBe(false);
    expect(isPlanLimitError(new NexusApiError("PLAN_LIMIT_REACHED", 403, "VALIDATION_ERROR"))).toBe(false);
    expect(isPlanLimitError({ code: "PLAN_LIMIT_REACHED", status: 429 })).toBe(false);
  });
  it("preserves server validation details and does not retry a mutation", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ error: { message: "Capacity is too small", code: "VALIDATION_ERROR", details: { field: "capacity" } } }, { status: 400 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(apiRequest("/api/events/event", { method: "PATCH", body: "{}" })).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR", details: { field: "capacity" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("finishes a stalled request with guidance that does not imply a mutation failed", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_path, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })));
    const result = expect(apiRequest("/api/events", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "REQUEST_TIMEOUT", message: expect.stringContaining("check its status") });
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a recoverable network problem", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(apiRequest("/api/me")).rejects.toMatchObject({ code: "NETWORK_ERROR", status: 0 });
  });

  it("honors caller cancellation without misreporting it as a timeout", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_path, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    })));
    const result = expect(apiRequest("/api/me", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await result;
  });

  it("preserves caller cancellation after headers arrive while reading the body", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => {
      controller.abort();
      throw new DOMException("Body read cancelled", "AbortError");
    } }));
    await expect(apiRequest("/api/me", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError", message: "Body read cancelled" });
  });

  it("keeps timeout guidance when the response body stalls after headers arrive", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_path, init: RequestInit) => Promise.resolve({ ok: true, status: 200, json: () => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Body read timed out", "AbortError")));
    }) })));
    const result = expect(apiRequest("/api/events", { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "REQUEST_TIMEOUT", status: 504 });
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([[45_000, 45_000], [120_000, 60_000], [0, 500], [Number.NaN, 30_000], [Number.POSITIVE_INFINITY, 30_000]])("bounds an explicit timeout of %s ms to %s ms without changing fetch options", async (requested, expected) => {
    vi.useFakeTimers();
    let settled = false;
    const fetcher = vi.fn((_path, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetcher);
    const result = apiRequest("/api/agent/query", { method: "POST", body: "{}" }, { timeoutMs: requested }).catch((error: unknown) => { settled = true; return error; });
    await vi.advanceTimersByTimeAsync(expected - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ code: "REQUEST_TIMEOUT", status: 504 });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty("timeoutMs");
    expect(vi.getTimerCount()).toBe(0);
  });
});
