import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";

const database = vi.hoisted(() => ({ $queryRaw: vi.fn(), $executeRaw: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: database }));

import { clearRateLimitsForTests, enforceRateLimit } from "@/lib/security/rate-limit";

describe("rate-limit storage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("RATE_LIMIT_PROVIDER", "memory");
    resetEnvForTests();
    clearRateLimitsForTests();
    database.$executeRaw.mockResolvedValue(0);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); resetEnvForTests(); });

  it("limits in-memory requests and permits traffic after expiry", async () => {
    vi.useFakeTimers();
    const options = { key: "user:example", limit: 2, windowMs: 60_000 };
    await enforceRateLimit(options);
    await enforceRateLimit(options);
    await expect(enforceRateLimit(options)).rejects.toMatchObject({ status: 429, headers: { "retry-after": "60" } });
    vi.advanceTimersByTime(60_001);
    await expect(enforceRateLimit(options)).resolves.toBeUndefined();
    expect(database.$queryRaw).not.toHaveBeenCalled();
  });

  it("uses an atomic shared database bucket and persists only a key digest", async () => {
    vi.stubEnv("RATE_LIMIT_PROVIDER", "database"); resetEnvForTests();
    database.$queryRaw.mockResolvedValue([{ count: 1, retryAfter: 60 }]);
    await enforceRateLimit({ key: "login:person@example.com", limit: 2, windowMs: 60_000 });
    const [sql, ...values] = database.$queryRaw.mock.calls[0]!;
    expect(sql.join("")).toContain('ON CONFLICT ("key") DO UPDATE');
    expect(values).toContain(createHash("sha256").update("login:person@example.com").digest("hex"));
    expect(JSON.stringify(values)).not.toContain("person@example.com");
    expect(database.$executeRaw).toHaveBeenCalledOnce();
  });

  it("uses the shared counter and retry window even with no local requests", async () => {
    vi.stubEnv("RATE_LIMIT_PROVIDER", "database"); resetEnvForTests();
    database.$queryRaw.mockResolvedValue([{ count: 9, retryAfter: 42 }]);
    await expect(enforceRateLimit({ key: "login:shared", limit: 8, windowMs: 60_000 })).rejects.toMatchObject({ status: 429, headers: { "retry-after": "42" } });
  });

  it("fails closed instead of reverting to per-process limits during a database outage", async () => {
    vi.stubEnv("RATE_LIMIT_PROVIDER", "database"); resetEnvForTests();
    database.$queryRaw.mockRejectedValue(new Error("private connection credentials"));
    await expect(enforceRateLimit({ key: "login:shared", limit: 8, windowMs: 60_000 })).rejects.toMatchObject({ status: 503, code: "PROVIDER_ERROR", headers: { "retry-after": "5" } });
  });
});
