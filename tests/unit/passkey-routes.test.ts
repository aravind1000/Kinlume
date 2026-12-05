import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { unauthenticated } from "@/lib/http/errors";
import { passkeyAuthenticationSchema, passkeyRegistrationSchema } from "@/lib/validation/passkeys";
const mocks = vi.hoisted(() => ({ getSession: vi.fn(), requireSession: vi.fn(), setSessionCookie: vi.fn(), beginLogin: vi.fn(), finishLogin: vi.fn(), beginRegister: vi.fn(), finishRegister: vi.fn(), remove: vi.fn(), list: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.getSession, requireSession: mocks.requireSession, setSessionCookie: mocks.setSessionCookie }));
vi.mock("@/server/services/passkey-service", () => ({ beginPasskeyAuthentication: mocks.beginLogin, finishPasskeyAuthentication: mocks.finishLogin, beginPasskeyRegistration: mocks.beginRegister, finishPasskeyRegistration: mocks.finishRegister, removePasskey: mocks.remove, listPasskeys: mocks.list }));
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: mocks.rate, rateLimitKey: (_request: Request, key: string, userId?: string) => `${key}:${userId ?? "ip"}`, rateLimitSubjectKey: (key: string, userId: string) => `${key}:${userId}` }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { POST as beginLogin } from "@/app/api/auth/passkeys/login/options/route";
import { POST as finishLogin } from "@/app/api/auth/passkeys/login/verify/route";
import { POST as beginRegister } from "@/app/api/auth/passkeys/register/options/route";
import { GET as list } from "@/app/api/auth/passkeys/route";
import { DELETE as remove } from "@/app/api/auth/passkeys/[id]/route";
const session = { userId: "member", sessionId: "browser", role: "USER", emailVerified: true, onboardingCompleted: true, legalAcceptanceCurrent: true };
const context = { params: Promise.resolve({ id: "owned-key" }) };
const input = { response: { id: "YQ", rawId: "YQ", type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: "YQ", authenticatorData: "YQ", signature: "YQ", userHandle: "YQ" } } };
const request = (path: string, body?: unknown, options: { origin?: string; cookie?: string; method?: string } = {}) => new NextRequest(`http://localhost:3000/api/auth/passkeys${path}`, { method: options.method ?? "POST", headers: { origin: options.origin ?? "http://localhost:3000", "content-type": "application/json", ...(options.cookie ? { cookie: options.cookie } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
beforeEach(() => { vi.resetAllMocks(); mocks.getSession.mockResolvedValue(session); mocks.requireSession.mockResolvedValue(session); mocks.beginLogin.mockResolvedValue({ options: { challenge: "public-challenge" }, token: "x".repeat(43) }); mocks.beginRegister.mockResolvedValue({ options: { challenge: "public-challenge" }, token: "x".repeat(43) }); mocks.finishLogin.mockResolvedValue({ user: { id: "member", legalAcceptanceCurrent: false }, token: "session-secret" }); mocks.list.mockResolvedValue([]); mocks.remove.mockResolvedValue({ deleted: true, otherSessionsRevoked: true }); });
describe("passkey routes preserve browser/session authorization", () => {
  it("starts sign-in without email enumeration or stale-session gates and sets a private binding cookie", async () => {
    mocks.getSession.mockResolvedValue({ ...session, legalAcceptanceCurrent: false });
    const response = await beginLogin(request("/login/options", {}), context);
    expect(response.status).toBe(200); expect(mocks.getSession).not.toHaveBeenCalled(); expect(mocks.rate).toHaveBeenCalled();
    const cookie = response.headers.get("set-cookie")!; expect(cookie).toContain("HttpOnly"); expect(cookie).toContain("SameSite=strict"); expect(cookie).toContain("Path=/api/auth/passkeys"); expect(cookie).toContain("Max-Age=300");
    expect(response.headers.get("cache-control")).toBe("private, no-store"); expect(await response.json()).toEqual({ data: { options: { challenge: "public-challenge" } } });
  });
  it("takes binding only from HttpOnly cookie and sets ordinary login session", async () => {
    const response = await finishLogin(request("/login/verify", input, { cookie: "kinlume_passkey_login=browser-bound" }), context);
    expect(response.status).toBe(200); expect(mocks.finishLogin).toHaveBeenCalledWith("browser-bound", input); expect(mocks.setSessionCookie).toHaveBeenCalledWith(response, "session-secret"); expect(response.headers.get("set-cookie")).toContain("Max-Age=0"); expect(await response.json()).not.toHaveProperty("data.token");
  });
  it("requires authenticated enrollment/password and binds it to the current session", async () => {
    expect((await beginRegister(request("/register/options", { currentPassword: "password" }), context)).status).toBe(200);
    expect(mocks.beginRegister).toHaveBeenCalledWith(session, "password"); mocks.requireSession.mockRejectedValue(unauthenticated()); mocks.getSession.mockResolvedValue(null);
    expect((await beginRegister(request("/register/options", { currentPassword: "password" }), context)).status).toBe(401);
  });
  it("applies legal/verification gates to enrollment but not credential sign-in", async () => {
    mocks.getSession.mockResolvedValue({ ...session, legalAcceptanceCurrent: false }); expect((await beginRegister(request("/register/options", { currentPassword: "password" }), context)).status).toBe(403); expect(mocks.beginRegister).not.toHaveBeenCalled();
  });
  it("denies cross-origin login and unbounded or impersonating input", async () => {
    expect((await beginLogin(request("/login/options", {}, { origin: "https://phishing.example" }), context)).status).toBe(400);
    expect((await beginLogin(request("/login/options", { email: "victim@example.test" }), context)).status).toBe(422);
    expect((await beginRegister(request("/register/options", { currentPassword: "password", userId: "victim" }), context)).status).toBe(422); expect(mocks.beginLogin).not.toHaveBeenCalled();
  });
  it("lists only viewer keys and password-confirms deletion of an owned key", async () => {
    expect((await list(request("", undefined, { method: "GET" }), context)).status).toBe(200); expect(mocks.list).toHaveBeenCalledWith("member");
    expect((await remove(request("/owned-key", { currentPassword: "password" }, { method: "DELETE" }), context)).status).toBe(200); expect(mocks.remove).toHaveBeenCalledWith(session, "owned-key", "password");
  });
  it("requires discoverable user handle, equal raw ID, and validated transports", () => {
    expect(passkeyAuthenticationSchema.safeParse(input).success).toBe(true);
    expect(passkeyAuthenticationSchema.safeParse({ response: { ...input.response, response: { ...input.response.response, userHandle: undefined } } }).success).toBe(false);
    expect(passkeyAuthenticationSchema.safeParse({ response: { ...input.response, rawId: "different" } }).success).toBe(false);
    const registration = { name: "Phone", response: { ...input.response, response: { clientDataJSON: "YQ", attestationObject: "YQ", transports: ["not-a-real-transport"] } } };
    expect(passkeyRegistrationSchema.safeParse(registration).success).toBe(false); registration.response.response.transports = ["internal"]; expect(passkeyRegistrationSchema.safeParse(registration).success).toBe(true);
  });
});
