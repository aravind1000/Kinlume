import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getEnv } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  replaceAvatar: vi.fn(),
  removeAvatar: vi.fn(),
  enforceRateLimit: vi.fn(),
}));

const session = {
  userId: "owner-id",
  role: "USER" as const,
  legalAcceptanceCurrent: true,
  emailVerified: true,
  onboardingCompleted: true,
};

vi.mock("@/lib/auth/session", () => ({ getSession: async () => session, requireSession: async () => session }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.enforceRateLimit, rateLimitKey: vi.fn(() => "key") }));
vi.mock("@/lib/security/request", async (original) => ({ ...await original<typeof import("@/lib/security/request")>(), enforceSameOrigin: vi.fn() }));
vi.mock("@/server/services/private-media-service", () => ({ replaceAvatar: mocks.replaceAvatar, removeAvatar: mocks.removeAvatar }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import { DELETE, POST } from "@/app/api/uploads/route";

const origin = new URL(getEnv().NEXTAUTH_URL).origin;

function avatarRequest() {
  const form = new FormData();
  form.set("file", new File([new Uint8Array([1, 2, 3])], "avatar.png", { type: "image/png" }));
  return new NextRequest(`${origin}/api/uploads`, { method: "POST", body: form, headers: { origin } });
}

describe("private avatar route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.replaceAvatar.mockResolvedValue({
      id: "opaque-object-id",
      url: "/api/media/opaque-object-id",
      mimeType: "image/webp",
      sizeBytes: 123,
      width: 320,
      height: 200,
    });
    mocks.removeAvatar.mockResolvedValue({ removed: true });
  });

  it("passes bounded multipart bytes to the durable media lifecycle and returns only an opaque handle", async () => {
    const response = await POST(avatarRequest(), { params: Promise.resolve({}) });
    expect(response.status).toBe(201);
    expect(mocks.replaceAvatar).toHaveBeenCalledWith("owner-id", { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" });
    const body = await response.json();
    expect(body).toEqual({ data: { object: {
      id: "opaque-object-id",
      url: "/api/media/opaque-object-id",
      mimeType: "image/webp",
      sizeBytes: 123,
      width: 320,
      height: 200,
    } } });
    expect(JSON.stringify(body)).not.toMatch(/objectKey|provider|checksum/i);
  });

  it("rejects duplicate file parts before invoking the lifecycle", async () => {
    const form = new FormData();
    form.append("file", new File(["one"], "one.png", { type: "image/png" }));
    form.append("file", new File(["two"], "two.png", { type: "image/png" }));
    const response = await POST(new NextRequest(`${origin}/api/uploads`, { method: "POST", body: form, headers: { origin } }), { params: Promise.resolve({}) });
    expect(response.status).toBe(400);
    expect(mocks.replaceAvatar).not.toHaveBeenCalled();
  });

  it("removes an avatar by revoking its inventory reference without provider I/O in the route", async () => {
    const response = await DELETE(new NextRequest(`${origin}/api/uploads`, { method: "DELETE", headers: { origin } }), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    expect(mocks.removeAvatar).toHaveBeenCalledWith("owner-id");
    expect(await response.json()).toEqual({ data: { removed: true } });
  });
});
