import { describe, expect, it } from "vitest";
import { enforceCanonicalApiRequest } from "@/lib/http/request-trust";

const canonical = "https://nexion.example";

function context(origin = canonical) {
  const url = new URL(origin);
  return {
    mode: "single" as const,
    requestId: "94fdbc8d-2a4c-45de-8f46-5947d7260ced",
    clientIp: "203.0.113.42",
    host: url.host,
    protocol: url.protocol.slice(0, -1) as "http" | "https",
    origin,
  };
}

describe("canonical API origin admission", () => {
  it("accepts a safe request only at the configured canonical origin", () => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/me`),
      context(),
      canonical,
    )).not.toThrow();
  });

  it("rejects wrong effective host or protocol with a generic bad request", () => {
    expect(() => enforceCanonicalApiRequest(
      new Request("http://internal-app/api/me"),
      context("http://internal-app"),
      canonical,
    )).toThrow("Request origin is invalid");
  });

  it.each(["/api/health/live", "/api/health/ready", "/api/health"])(
    "allows the minimal internal GET health target %s without canonical Host",
    (pathname) => {
      expect(() => enforceCanonicalApiRequest(
        new Request(`http://internal-app${pathname}`),
        context("http://internal-app"),
        canonical,
      )).not.toThrow();
    },
  );

  it("does not exempt a state-changing health request", () => {
    expect(() => enforceCanonicalApiRequest(
      new Request("http://internal-app/api/health/ready", { method: "POST" }),
      context("http://internal-app"),
      canonical,
    )).toThrow("Request origin is invalid");
  });

  it.each([
    ["missing browser origin", {}],
    ["cross-site origin", { origin: "https://attacker.example" }],
    ["comma-separated origin", { origin: `${canonical}, https://attacker.example` }],
    ["cross-site referrer", { referer: "https://attacker.example/page" }],
    ["spoofed prefetch", { origin: "https://attacker.example", purpose: "prefetch", "next-router-prefetch": "1" }],
  ])("rejects %s on a state-changing API", (_label, headers) => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/me`, { method: "PATCH", headers }),
      context(),
      canonical,
    )).toThrow("Request origin is invalid");
  });

  it("accepts an exact canonical Origin or Referer for state changes", () => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/me`, { method: "PATCH", headers: { origin: canonical } }),
      context(),
      canonical,
    )).not.toThrow();
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/me`, { method: "PATCH", headers: { referer: `${canonical}/settings` } }),
      context(),
      canonical,
    )).not.toThrow();
  });

  it.each([
    `${canonical}/unexpected-path`,
    `${canonical}?unexpected=query`,
    `${canonical}#unexpected-fragment`,
  ])("rejects a non-origin value in the Origin header: %s", (origin) => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/me`, { method: "PATCH", headers: { origin } }),
      context(),
      canonical,
    )).toThrow("Request origin is invalid");
  });

  it("allows the signed payment webhook to omit a browser Origin but not canonical Host", () => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/billing/webhook`, { method: "POST" }),
      context(),
      canonical,
    )).not.toThrow();
    expect(() => enforceCanonicalApiRequest(
      new Request("http://internal-app/api/billing/webhook", { method: "POST" }),
      context("http://internal-app"),
      canonical,
    )).toThrow("Request origin is invalid");
  });

  it.each([
    { name: "origin", value: "https://attacker.example" },
    { name: "referer", value: "https://attacker.example/checkout" },
  ])("does not let the webhook exception admit hostile browser provenance: %o", ({ name, value }) => {
    expect(() => enforceCanonicalApiRequest(
      new Request(`${canonical}/api/billing/webhook`, { method: "POST", headers: { [name]: value } }),
      context(),
      canonical,
    )).toThrow("Request origin is invalid");
  });
});
