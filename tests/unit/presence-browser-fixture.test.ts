import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetFounderPresenceHeartbeatBucket } from "../e2e/support/presence-fixture";

const mocks = vi.hoisted(() => ({ construct: vi.fn(), find: vi.fn(), remove: vi.fn(), disconnect: vi.fn() }));
vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    user = { findUnique: mocks.find };
    rateLimitBucket = { deleteMany: mocks.remove };
    $disconnect = mocks.disconnect;
    constructor(options: unknown) { mocks.construct(options); }
  },
}));

const testUrl = "postgresql://fixture:fixture@127.0.0.1:55432/nexus_test?schema=public";
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXUS_E2E_EXTERNAL_SERVER", "1");
  vi.stubEnv("NEXUS_E2E_APP_URL", "http://localhost:3100");
  vi.stubEnv("NEXUS_TEST_DATABASE_URL", testUrl);
  vi.stubEnv("DATABASE_URL", testUrl);
  mocks.find.mockResolvedValue({ id: "seeded-founder" });
  mocks.remove.mockResolvedValue({ count: 1 });
  mocks.disconnect.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("founder browser presence fixture", () => {
  it("resets exactly the seeded founder heartbeat bucket and disconnects", async () => {
    await resetFounderPresenceHeartbeatBucket();
    expect(mocks.construct).toHaveBeenCalledWith({ datasourceUrl: testUrl });
    expect(mocks.find).toHaveBeenCalledWith({ where: { email: "founder@nexus.local" }, select: { id: true } });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({
      where: { key: createHash("sha256").update("presence-heartbeat:seeded-founder").digest("hex") },
    });
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it.each([
    ["NEXUS_E2E_EXTERNAL_SERVER", "0"],
    ["NEXUS_E2E_APP_URL", "https://app.example"],
    ["NEXUS_E2E_APP_URL", "http://localhost:3100/path"],
    ["NEXUS_TEST_DATABASE_URL", "postgresql://fixture:fixture@localhost/nexus"],
    ["NEXUS_TEST_DATABASE_URL", "postgresql://fixture:fixture@localhost/nexus_test?host=remote.example"],
    ["DATABASE_URL", "postgresql://fixture:fixture@localhost/nexus"],
  ])("rejects unsafe %s before constructing a database client", async (key, value) => {
    vi.stubEnv(key, value);
    await expect(resetFounderPresenceHeartbeatBucket()).rejects.toThrow(/owned loopback browser.*nexus_test/);
    expect(mocks.construct).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("does not remove any bucket if the seeded founder is absent", async () => {
    mocks.find.mockResolvedValue(null);
    await expect(resetFounderPresenceHeartbeatBucket()).rejects.toThrow(/missing its seeded founder/);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });
});
