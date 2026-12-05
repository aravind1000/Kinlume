import { NextRequest } from "next/server";

const boundary = vi.hoisted(() => ({
  getSession: vi.fn(async () => null),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: boundary.getSession }));
vi.mock("@/lib/logging/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { apiRoute } from "@/lib/http/route";

const handler = vi.fn(async () => Response.json({ ok: true }));
const guarded = apiRoute(handler);
const context = { params: Promise.resolve({}) };

beforeEach(() => {
  handler.mockClear();
  boundary.getSession.mockClear();
});

it("admits an API request only at the configured origin and emits a server request ID", async () => {
  const response = await guarded(new NextRequest("http://localhost:3000/api/me"), context);

  expect(response.status).toBe(200);
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
  expect(handler).toHaveBeenCalledOnce();
});

it("rejects the wrong effective host before authentication or route logic", async () => {
  const response = await guarded(new NextRequest("http://attacker.example/api/me"), context);

  expect(response.status).toBe(400);
  expect(boundary.getSession).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});

it("requires the exact browser origin for state-changing APIs", async () => {
  const missing = await guarded(new NextRequest("http://localhost:3000/api/me", { method: "PATCH" }), context);
  const valid = await guarded(new NextRequest("http://localhost:3000/api/me", {
    method: "PATCH",
    headers: { origin: "http://localhost:3000" },
  }), context);

  expect(missing.status).toBe(400);
  expect(valid.status).toBe(200);
  expect(handler).toHaveBeenCalledOnce();
});

it.each(["/api/auth/login", "/api/auth/register", "/api/auth/reset-password"])(
  "retains canonical-origin checks before public authentication: %s",
  async (pathname) => {
    const response = await guarded(new NextRequest(`http://localhost:3000${pathname}`, {
      method: "POST",
      headers: { origin: "https://attacker.example" },
    }), context);

    expect(response.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  },
);

it("ignores a caller request ID when no proxy is trusted", async () => {
  const supplied = "94fdbc8d-2a4c-45de-8f46-5947d7260ced";
  const response = await guarded(new NextRequest("http://localhost:3000/api/me", {
    headers: { "x-request-id": supplied },
  }), context);

  expect(response.headers.get("x-request-id")).not.toBe(supplied);
});

it("keeps only liveness and readiness GETs reachable on an internal target host", async () => {
  const health = await guarded(new NextRequest("http://internal-app/api/health/ready"), context);
  const nonHealth = await guarded(new NextRequest("http://internal-app/api/plans"), context);

  expect(health.status).toBe(200);
  expect(nonHealth.status).toBe(400);
});

it.each([
  "/api/health",
  "/api/health/live",
  "/api/health/ready",
])("keeps exact GET health probes free of session database access: %s", async (pathname) => {
  const response = await guarded(new NextRequest(`http://localhost:3000${pathname}`), context);

  expect(response.status).toBe(200);
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
  expect(boundary.getSession).not.toHaveBeenCalled();
  expect(handler).toHaveBeenCalledOnce();
});

it.each([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/verify-email",
])("ignores an incidental unusable session on public credential or token requests: %s", async (pathname) => {
  boundary.getSession.mockRejectedValueOnce(new Error("Incidental session cannot be resolved"));
  try {
    const response = await guarded(new NextRequest(`http://localhost:3000${pathname}`, {
      method: "POST",
      headers: { origin: "http://localhost:3000" },
    }), context);

    expect(response.status).toBe(200);
    expect(boundary.getSession).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    boundary.getSession.mockReset().mockResolvedValue(null);
  }
});

it.each([
  ["HEAD", "/api/health"],
  ["POST", "/api/health"],
  ["GET", "/api/health/ready/extra"],
  ["GET", "/api/me"],
  ["GET", "/api/auth/login"],
  ["POST", "/api/auth/login/extra"],
  ["POST", "/api/auth/resend-verification"],
])("retains session resolution outside exact public auth and health requests: %s %s", async (method, pathname) => {
  const response = await guarded(new NextRequest(`http://localhost:3000${pathname}`, {
    method,
    headers: method === "POST" ? { origin: "http://localhost:3000" } : undefined,
  }), context);

  expect(response.status).toBe(200);
  expect(boundary.getSession).toHaveBeenCalledOnce();
  expect(handler).toHaveBeenCalledOnce();
});
