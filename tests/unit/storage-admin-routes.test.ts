import { NextRequest } from "next/server";
import { getEnv } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  requireSession: vi.fn(),
  elevation: vi.fn(),
  list: vi.fn(),
  retry: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: mocks.getSession,
  requireSession: mocks.requireSession,
}));
vi.mock("@/server/services/admin-elevation-service", () => ({ requireAdminElevation: mocks.elevation }));
vi.mock("@/server/services/storage-operations-service", () => ({
  listStorageDeadLetters: mocks.list,
  retryFailedStorageObject: mocks.retry,
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as listStorage } from "@/app/api/admin/storage/route";
import { POST as retryStorage } from "@/app/api/admin/storage/[id]/retry/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;
const admin = { userId: "admin-1", sessionId: "session-admin", role: "ADMIN" as const };
const credential = { ...admin, tokenHash: "a".repeat(64), requiredScope: "DEAD_LETTER_RETRY" as const };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue(null);
  mocks.requireSession.mockResolvedValue(admin);
  mocks.elevation.mockResolvedValue(credential);
  mocks.list.mockResolvedValue([]);
  mocks.retry.mockResolvedValue({ id: "object-1", purpose: "MESSAGE_IMAGE", attemptCount: 0, lastErrorCode: null, updatedAt: new Date() });
});

describe("storage cleanup admin routes", () => {
  it("allows only administrators to list the redacted dead-letter queue", async () => {
    const response = await listStorage(new NextRequest(`${origin}/api/admin/storage?limit=25`), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.list).toHaveBeenCalledWith(25);

    mocks.requireSession.mockResolvedValueOnce({ ...admin, role: "MODERATOR" });
    const denied = await listStorage(new NextRequest(`${origin}/api/admin/storage`), { params: Promise.resolve({}) });
    expect(denied.status).toBe(403);
  });

  it("requires same-origin DEAD_LETTER_RETRY elevation before retrying", async () => {
    const request = new NextRequest(`${origin}/api/admin/storage/object-1/retry`, { method: "POST", headers: { origin } });
    const response = await retryStorage(request, { params: Promise.resolve({ id: "object-1" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.elevation).toHaveBeenCalledWith(request, "DEAD_LETTER_RETRY");
    expect(mocks.retry).toHaveBeenCalledWith(credential, "object-1");

    const crossOrigin = new NextRequest(`${origin}/api/admin/storage/object-1/retry`, { method: "POST", headers: { origin: "https://evil.example" } });
    const crossOriginResponse = await retryStorage(crossOrigin, { params: Promise.resolve({ id: "object-1" }) });
    expect(crossOriginResponse.status).toBe(400);
    expect(await crossOriginResponse.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(mocks.retry).toHaveBeenCalledTimes(1);
  });
});
