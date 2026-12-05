import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";
import { proxy } from "@/proxy";
import { LOCAL_DOCUMENT_REDIRECT_HEADER, localDocumentDestination } from "@/lib/http/local-document-origin";

const forwardedRedirectHeader = `x-middleware-request-${LOCAL_DOCUMENT_REDIRECT_HEADER}`;

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXTAUTH_URL", "http://localhost:3000");
  vi.stubEnv("TRUST_PROXY_MODE", "none");
  resetEnvForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("development document origin", () => {
  it.each(["127.0.0.1:3000", "[::1]:3000"])("redirects %s before rendering authentication forms", (host) => {
    const response = proxy(new NextRequest("http://localhost:3000/login?next=%2Fhome", { headers: { host } }));
    expect(response.headers.get(forwardedRedirectHeader)).toBe("http://localhost:3000/login?next=%2Fhome");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("captures an invitation only after reaching the canonical origin", () => {
    const invite = "I".repeat(43);
    const first = proxy(new NextRequest(`http://127.0.0.1:3000/signup?invite=${invite}`, { headers: { host: "127.0.0.1:3000" } }));
    expect(first.headers.get(forwardedRedirectHeader)).toBe(`http://localhost:3000/signup?invite=${invite}`);
    expect(first.cookies.getAll()).toEqual([]);
    const second = proxy(new NextRequest(first.headers.get(forwardedRedirectHeader)!));
    expect(second.headers.get("location")).toBe("http://localhost:3000/signup");
    expect(second.cookies.getAll()).toHaveLength(2);
  });

  it.each(["localhost:3000", "127.0.0.1:3001", "evil.example:3000", "localhost:3000@evil.example"])(
    "does not redirect canonical or unrecognized hosts (%s)", (host) => {
      const response = proxy(new NextRequest("http://localhost:3000/login", { headers: { host } }));
      expect(response.headers.has(forwardedRedirectHeader)).toBe(false);
    },
  );

  it("does not redirect API requests or POST documents", () => {
    for (const request of [
      new NextRequest("http://127.0.0.1:3000/api/auth/login", { method: "POST" }),
      new NextRequest("http://127.0.0.1:3000/login", { method: "POST" }),
    ]) expect(proxy(request).headers.has(forwardedRedirectHeader)).toBe(false);
  });

  it("does not treat a public deployment as a loopback development site", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://nexion.example");
    resetEnvForTests();
    expect(proxy(new NextRequest("http://127.0.0.1:3000/login", { headers: { host: "127.0.0.1:3000" } })).headers.has(forwardedRedirectHeader)).toBe(false);
  });

  it("does not enable the development alias in test or production mode", () => {
    vi.stubEnv("NODE_ENV", "test");
    resetEnvForTests();
    expect(proxy(new NextRequest("http://127.0.0.1:3000/login", { headers: { host: "127.0.0.1:3000" } })).headers.has(forwardedRedirectHeader)).toBe(false);
  });

  it("strips client-supplied redirect headers before rendering", () => {
    const response = proxy(new NextRequest("http://localhost:3000/login", { headers: { [LOCAL_DOCUMENT_REDIRECT_HEADER]: "https://attacker.example" } }));
    expect(response.headers.has(forwardedRedirectHeader)).toBe(false);
    expect(response.headers.get("x-middleware-override-headers")).not.toContain(LOCAL_DOCUMENT_REDIRECT_HEADER);
  });

  it("validates renderer destinations against the exact loopback canonical origin", () => {
    const canonical = "http://localhost:3000";
    expect(localDocumentDestination(`${canonical}/signup?ref=hello`, canonical)).toBe(`${canonical}/signup?ref=hello`);
    for (const invalid of [null, "not a url", "https://attacker.example", "http://localhost:3001/login", "http://user@localhost:3000/login"]) {
      expect(localDocumentDestination(invalid, canonical)).toBeNull();
    }
    expect(localDocumentDestination("https://nexion.example/login", "https://nexion.example")).toBeNull();
  });
});
