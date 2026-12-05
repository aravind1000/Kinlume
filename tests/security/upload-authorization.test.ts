import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), readPrivateMedia: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/server/services/private-media-service", () => ({ readPrivateMedia: mocks.readPrivateMedia }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET as GET_MEDIA } from "@/app/api/media/[id]/route";
import { GET as GET_LEGACY } from "@/app/api/uploads/[...key]/route";

describe("private media route boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(null);
    mocks.readPrivateMedia.mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      headers: {
        "content-type": "image/webp",
        "cache-control": "private, no-store, max-age=0",
        pragma: "no-cache",
        vary: "Cookie",
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
        "content-security-policy": "default-src 'none'; img-src 'self'; sandbox",
      },
    });
  });

  it("passes the current optional viewer to the two-phase authorization service", async () => {
    mocks.getSession.mockResolvedValue({ userId: "viewer-id", role: "USER", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true });
    const response = await GET_MEDIA(new NextRequest("http://localhost:3000/api/media/opaque-id"), { params: Promise.resolve({ id: "opaque-id" }) });
    expect(response.status).toBe(200);
    expect(mocks.readPrivateMedia).toHaveBeenCalledWith("viewer-id", "opaque-id");
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("vary")).toBe("Cookie");
  });

  it("never exposes provider keys through the legacy route", async () => {
    const response = await GET_LEGACY(new NextRequest("http://localhost:3000/api/uploads/owner/secret.webp"), { params: Promise.resolve({ key: ["owner", "secret.webp"] }) });
    expect(response.status).toBe(404);
    expect(mocks.readPrivateMedia).not.toHaveBeenCalled();
  });
});
