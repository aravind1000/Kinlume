import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getEnv } from "@/lib/config/env";
import { ApiError, unauthenticated } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({
  session: {
    current: {
      userId: "anonymous-member-id",
      role: "USER" as const,
      legalAcceptanceCurrent: true,
      emailVerified: true,
      onboardingCompleted: true,
    } as {
      userId: string;
      role: "USER";
      legalAcceptanceCurrent: boolean;
      emailVerified: boolean;
      onboardingCompleted: boolean;
    } | null,
  },
  requireSession: vi.fn(),
  enforceRateLimit: vi.fn(),
  rateLimitKey: vi.fn(),
  reveal: vi.fn(),
  end: vi.fn(),
  deleteMessage: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => mocks.session.current),
  requireSession: mocks.requireSession,
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: mocks.enforceRateLimit,
  rateLimitKey: mocks.rateLimitKey,
}));
vi.mock("@/server/services/messaging-service", () => ({
  consentToIdentityReveal: mocks.reveal,
  endAnonymousConversation: mocks.end,
  deleteMessage: mocks.deleteMessage,
  editMessage: vi.fn(),
}));
vi.mock("@/lib/logging/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST as revealIdentity } from "@/app/api/conversations/[id]/reveal/route";
import { POST as endAnonymousConversation } from "@/app/api/conversations/[id]/end/route";
import { DELETE as deleteMessage } from "@/app/api/messages/[id]/route";

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;

function mutationRequest(path: string, method: "POST" | "DELETE", includeOrigin = true): NextRequest {
  const appOrigin = new URL(getEnv().NEXTAUTH_URL).origin;
  return new NextRequest(`${appOrigin}${path}`, {
    method,
    headers: includeOrigin ? { origin: appOrigin } : undefined,
  });
}

async function invoke(handler: Handler, path: string, method: "POST" | "DELETE", includeOrigin = true) {
  return handler(mutationRequest(path, method, includeOrigin), { params: Promise.resolve({ id: "resource-id" }) });
}

describe("anonymous lifecycle mutation route throttles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.current = {
      userId: "anonymous-member-id",
      role: "USER",
      legalAcceptanceCurrent: true,
      emailVerified: true,
      onboardingCompleted: true,
    };
    mocks.requireSession.mockImplementation(async () => {
      if (!mocks.session.current) throw unauthenticated();
      return mocks.session.current;
    });
    mocks.rateLimitKey.mockImplementation((_request: Request, scope: string, userId?: string) => `${scope}:${userId ?? "anonymous"}`);
    mocks.enforceRateLimit.mockResolvedValue(undefined);
    mocks.reveal.mockResolvedValue({ revealed: false });
    mocks.end.mockResolvedValue({ ended: true });
    mocks.deleteMessage.mockResolvedValue({ deleted: true });
  });

  it.each([
    {
      name: "identity reveal",
      handler: revealIdentity,
      path: "/api/conversations/resource-id/reveal",
      method: "POST" as const,
      scope: "anonymous-decision",
      limit: 30,
      windowMs: 60 * 60_000,
      service: mocks.reveal,
    },
    {
      name: "anonymous end",
      handler: endAnonymousConversation,
      path: "/api/conversations/resource-id/end",
      method: "POST" as const,
      scope: "anonymous-decision",
      limit: 30,
      windowMs: 60 * 60_000,
      service: mocks.end,
    },
    {
      name: "message deletion",
      handler: deleteMessage,
      path: "/api/messages/resource-id",
      method: "DELETE" as const,
      scope: "message-delete",
      limit: 60,
      windowMs: 60_000,
      service: mocks.deleteMessage,
    },
  ])("rate-limits $name before invoking the service", async ({ handler, path, method, scope, limit, windowMs, service }) => {
    mocks.enforceRateLimit.mockRejectedValueOnce(new ApiError(429, "RATE_LIMITED", "Too many requests"));

    const response = await invoke(handler, path, method);

    expect(response.status).toBe(429);
    expect(mocks.rateLimitKey).toHaveBeenCalledWith(expect.any(NextRequest), scope, "anonymous-member-id");
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      limit,
      windowMs,
      key: `${scope}:anonymous-member-id`,
    });
    expect(service).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin reveal before authentication or throttling", async () => {
    const response = await invoke(revealIdentity, "/api/conversations/resource-id/reveal", "POST", false);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "BAD_REQUEST" } });
    expect(mocks.requireSession).not.toHaveBeenCalled();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.reveal).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated end before consuming a rate-limit bucket", async () => {
    mocks.session.current = null;

    const response = await invoke(endAnonymousConversation, "/api/conversations/resource-id/end", "POST");

    expect(response.status).toBe(401);
    expect(mocks.requireSession).toHaveBeenCalledOnce();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.end).not.toHaveBeenCalled();
  });
});
