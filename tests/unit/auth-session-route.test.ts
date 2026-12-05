import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  session: {
    userId: "member-1",
    role: "USER" as const,
    legalAcceptanceCurrent: false,
    emailVerified: false,
    onboardingCompleted: false,
  },
}));
const profile = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn(async () => auth.session) }));
vi.mock("@/server/services/profile-service", () => ({ getOwnProfile: profile.get }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { GET } from "@/app/api/auth/session/route";

it("returns the persisted legal gate state without exposing acceptance evidence", async () => {
  profile.get.mockResolvedValue({ id: "member-1", onboardingCompleted: false, profile: { firstName: "Member" } });

  const response = await GET(new NextRequest("http://localhost:3000/api/auth/session"), { params: Promise.resolve({}) });

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    data: {
      authenticated: true,
      user: {
        id: "member-1",
        onboardingCompleted: false,
        profile: { firstName: "Member" },
        legalAcceptanceCurrent: false,
      },
    },
  });
});
