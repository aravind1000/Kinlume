import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { buildContentSecurityPolicy, proxy } from "@/proxy";
import { resetEnvForTests } from "@/lib/config/env";

const projectRoot = process.cwd();

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("strict per-request document CSP", () => {
  it("emits a unique nonce and forwards the same policy into rendering", () => {
    const first = proxy(new NextRequest("http://localhost:3000/home"));
    const second = proxy(new NextRequest("http://localhost:3000/home"));
    const firstPolicy = first.headers.get("content-security-policy") ?? "";
    const secondPolicy = second.headers.get("content-security-policy") ?? "";
    const firstNonce = firstPolicy.match(/'nonce-([^']+)'/u)?.[1];
    const secondNonce = secondPolicy.match(/'nonce-([^']+)'/u)?.[1];

    expect(firstNonce).toBeTruthy();
    expect(secondNonce).toBeTruthy();
    expect(firstNonce).not.toBe(secondNonce);
    expect(first.headers.get("x-middleware-request-x-nonce")).toBe(firstNonce);
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(firstPolicy);
  });

  it("keeps production scripts and style attributes strict", () => {
    const policy = buildContentSecurityPolicy("test-nonce", false);

    expect(policy).toContain("script-src 'self' 'nonce-test-nonce' 'strict-dynamic'");
    expect(policy).toContain("style-src 'self' 'nonce-test-nonce'");
    expect(policy).toContain("style-src-attr 'none'");
    expect(policy).not.toContain("style-src-elem");
    expect(policy).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("'unsafe-eval'");
  });

  it("allows unsafe eval only for the development debugger", () => {
    expect(buildContentSecurityPolicy("test-nonce", true)).toContain("'unsafe-eval'");
  });

  it("permits development-tool style elements without relaxing scripts or style attributes", () => {
    const directives = buildContentSecurityPolicy("test-nonce", true).split("; ");

    expect(directives).toContain("style-src-elem 'self' 'unsafe-inline'");
    expect(directives).toContain("style-src 'self' 'nonce-test-nonce'");
    expect(directives).toContain("style-src-attr 'none'");
    expect(directives).toContain("script-src-attr 'none'");
    expect(directives.filter((directive) => directive.includes("'unsafe-inline'")))
      .toEqual(["style-src-elem 'self' 'unsafe-inline'"]);
  });

  it.each(["production", "test"])("does not enable the development exception in %s", (environment) => {
    vi.stubEnv("NODE_ENV", environment);
    // No runtime/provider credentials are needed to test header selection.
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const response = proxy(new NextRequest("http://localhost:3000/login"));
    const policy = response.headers.get("content-security-policy") ?? "";

    expect(policy).toContain("style-src-attr 'none'");
    expect(policy).not.toContain("style-src-elem");
    expect(policy).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("'unsafe-eval'");
  });

  it.each(["/api/me", "/_next/static/chunk.js", "/_next/image", "/icon.svg", "/icon-maskable.svg", "/manifest.webmanifest"])(
    "does not attach document CSP to %s",
    (pathname) => {
      const response = proxy(new NextRequest(`http://localhost:3000${pathname}`));
      expect(response.headers.has("content-security-policy")).toBe(false);
    },
  );

  it("still protects document routes and HTML error pages containing a dot", () => {
    const response = proxy(new NextRequest("http://localhost:3000/profiles/alice.smith"));
    expect(response.headers.get("content-security-policy")).toContain("'strict-dynamic'");
  });

  it("keeps invitation redirects bearer-scrubbed and applies CSP only to the clean document", () => {
    const invitation = "I".repeat(43);
    const redirect = proxy(new NextRequest(`http://localhost:3000/signup?invite=${invitation}`));
    const clean = proxy(new NextRequest("http://localhost:3000/signup"));

    expect(redirect.status).toBe(307);
    expect(redirect.headers.has("content-security-policy")).toBe(false);
    expect(clean.headers.get("content-security-policy")).toContain("'strict-dynamic'");
  });

  it("uses the strict single-proxy parser before rendering a document", () => {
    vi.stubEnv("TRUST_PROXY_MODE", "single");
    resetEnvForTests();
    const rejected = proxy(new NextRequest("http://internal-app:3000/home"));
    const accepted = proxy(new NextRequest("http://internal-app:3000/home", {
      headers: {
        "x-forwarded-for": "203.0.113.42",
        "x-real-ip": "203.0.113.42",
        "x-forwarded-host": "nexion.example",
        "x-forwarded-proto": "https",
        "x-request-id": "94fdbc8d-2a4c-45de-8f46-5947d7260ced",
      },
    }));

    expect(rejected.status).toBe(400);
    expect(accepted.headers.get("content-security-policy")).toContain("'strict-dynamic'");
  });

  it("forces dynamic rendering and explicitly nonces the early theme script", () => {
    const source = readFileSync(join(projectRoot, "src/app/layout.tsx"), "utf8");

    expect(source).toContain("await connection()");
    expect(source).toContain("await headers()");
    expect(source).toMatch(/<script[^>]+nonce=/u);
  });

  it("does not configure a static global CSP that would overwrite the nonce policy", () => {
    const source = readFileSync(join(projectRoot, "next.config.ts"), "utf8");
    expect(source).not.toContain("Content-Security-Policy");
    expect(source).not.toContain("unsafe-inline");
  });
});
