import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forbidden } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.session }));
vi.mock("@/server/services/private-media-service", () => ({ readPrivateMedia: mocks.read }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: (_request: Request, key: string, userId?: string) => `${key}:${userId ?? "anonymous"}` }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { GET } from "@/app/api/media/[id]/route";

const context = { params: Promise.resolve({ id: "private-file" }) };
const request = (range?: string) => new NextRequest("http://localhost:3000/api/media/private-file", { headers: range ? { range } : {} });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ userId: "recipient", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true });
  mocks.read.mockResolvedValue({ bytes: new Uint8Array([0, 1, 2, 3, 4, 5]), headers: {
    "content-type": "audio/mpeg", "content-length": "6", "cache-control": "private, no-store, max-age=0",
    "x-content-type-options": "nosniff", vary: "Cookie", "content-disposition": "attachment; filename=\"clip.mp3\"",
  } });
});

describe("authorized private media range responses", () => {
  it("serves authorized complete bytes with private headers and a bounded read rate", async () => {
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(mocks.read).toHaveBeenCalledExactlyOnceWith("recipient", "private-file");
    expect(mocks.rate).toHaveBeenCalledWith({ key: "media-read:recipient", limit: 240, windowMs: 60_000 });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each([["bytes=1-3", [1, 2, 3], "bytes 1-3/6"], ["bytes=-2", [4, 5], "bytes 4-5/6"], ["bytes=4-999", [4, 5], "bytes 4-5/6"]])("supports bounded seeking %s", async (range, bytes, contentRange) => {
    const response = await GET(request(range as string), context);
    expect(response.status).toBe(206);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(bytes);
    expect(response.headers.get("content-range")).toBe(contentRange);
    expect(response.headers.get("content-length")).toBe(String(bytes.length));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
  it("returns 416 for invalid ranges only after authorization, without returning content", async () => {
    const response = await GET(request("bytes=7-"), context);
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */6");
    expect(await response.text()).toBe("");
    mocks.read.mockRejectedValue(forbidden());
    const denied = await GET(request("bytes=7-"), context);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("content-range")).toBeNull();
  });
});
