import { describe, expect, it } from "vitest";
import {
  parseRequestTrustContext,
  type ProxyTrustMode,
} from "@/lib/http/request-trust";

const trustedHeaders = {
  "x-forwarded-for": "203.0.113.42",
  "x-real-ip": "203.0.113.42",
  "x-forwarded-host": "nexion.example",
  "x-forwarded-proto": "https",
  "x-request-id": "94fdbc8d-2a4c-45de-8f46-5947d7260ced",
};

function parse(headers: HeadersInit, mode: ProxyTrustMode = "single") {
  return parseRequestTrustContext(
    new Request("http://internal-app:3000/api/me", { headers }),
    { mode, generateRequestId: () => "be20ebc8-c93c-43e2-9cc2-0edfb29936fc" },
  );
}

describe("canonical request trust context", () => {
  it("ignores every caller-controlled forwarding field in none mode", () => {
    expect(parse({
      ...trustedHeaders,
      "x-forwarded-for": "198.51.100.7",
      "x-forwarded-host": "attacker.example",
      "x-forwarded-proto": "https",
      "x-request-id": "94fdbc8d-2a4c-45de-8f46-5947d7260ced",
    }, "none")).toEqual({
      mode: "none",
      requestId: "be20ebc8-c93c-43e2-9cc2-0edfb29936fc",
      clientIp: "unknown",
      host: "internal-app:3000",
      protocol: "http",
      origin: "http://internal-app:3000",
    });
  });

  it("accepts exactly one canonical value from the selected single proxy", () => {
    expect(parse(trustedHeaders)).toEqual({
      mode: "single",
      requestId: trustedHeaders["x-request-id"],
      clientIp: "203.0.113.42",
      host: "nexion.example",
      protocol: "https",
      origin: "https://nexion.example",
    });
  });

  it.each(["/api/health", "/api/health/live", "/api/health/ready"])(
    "allows the exact forwarding shape Next synthesizes for an internal GET probe: %s",
    (pathname) => {
      expect(parseRequestTrustContext(
        new Request(`http://internal-target:3000${pathname}`, {
          headers: {
            host: "internal-target:3000",
            "x-forwarded-for": "127.0.0.1",
            "x-forwarded-host": "internal-target:3000",
            "x-forwarded-port": "3000",
            "x-forwarded-proto": "http",
          },
        }),
        { mode: "single", generateRequestId: () => "be20ebc8-c93c-43e2-9cc2-0edfb29936fc" },
      )).toEqual({
        mode: "single",
        requestId: "be20ebc8-c93c-43e2-9cc2-0edfb29936fc",
        clientIp: "unknown",
        host: "internal-target:3000",
        protocol: "http",
        origin: "http://internal-target:3000",
      });
    },
  );

  it.each([
    ["no synthesized headers", {}],
    ["partial synthesized headers", { "x-forwarded-for": "127.0.0.1" }],
    ["a conflicting host", {
      host: "internal-target:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "attacker.example:3000",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "http",
    }],
    ["a conflicting protocol", {
      host: "internal-target:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "internal-target:3000",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "https",
    }],
    ["a conflicting port", {
      host: "internal-target:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "internal-target:3000",
      "x-forwarded-port": "443",
      "x-forwarded-proto": "http",
    }],
    ["an edge request ID without an edge real IP", {
      host: "internal-target:3000",
      "x-forwarded-for": "127.0.0.1",
      "x-forwarded-host": "internal-target:3000",
      "x-forwarded-port": "3000",
      "x-forwarded-proto": "http",
      "x-request-id": "94fdbc8d-2a4c-45de-8f46-5947d7260ced",
    }],
  ])("rejects an internal health probe with %s", (_label, headers) => {
    expect(() => parseRequestTrustContext(
      new Request("http://internal-target:3000/api/health/live", { headers }),
      { mode: "single", generateRequestId: () => "be20ebc8-c93c-43e2-9cc2-0edfb29936fc" },
    )).toThrow("Request routing headers are invalid");
  });

  it("accepts a bracketed IPv6 client and a bounded canonical host port", () => {
    expect(parse({
      ...trustedHeaders,
      "x-forwarded-for": "2001:db8::42",
      "x-real-ip": "2001:db8::42",
      "x-forwarded-host": "nexion.example:8443",
    })).toMatchObject({
      clientIp: "2001:db8::42",
      host: "nexion.example:8443",
      origin: "https://nexion.example:8443",
    });
  });

  it.each([
    ["missing client IP", { ...trustedHeaders, "x-forwarded-for": undefined }],
    ["missing edge real IP", { ...trustedHeaders, "x-real-ip": undefined }],
    ["missing forwarded host", { ...trustedHeaders, "x-forwarded-host": undefined }],
    ["missing forwarded protocol", { ...trustedHeaders, "x-forwarded-proto": undefined }],
    ["missing request ID", { ...trustedHeaders, "x-request-id": undefined }],
    ["comma-separated client IPs", { ...trustedHeaders, "x-forwarded-for": "198.51.100.1, 203.0.113.42" }],
    ["comma-separated hosts", { ...trustedHeaders, "x-forwarded-host": "nexion.example, attacker.example" }],
    ["invalid client IP", { ...trustedHeaders, "x-forwarded-for": "client.example" }],
    ["conflicting real IP", { ...trustedHeaders, "x-real-ip": "203.0.113.99" }],
    ["credentialed host", { ...trustedHeaders, "x-forwarded-host": "user@nexion.example" }],
    ["host with a path", { ...trustedHeaders, "x-forwarded-host": "nexion.example/path" }],
    ["unsupported protocol", { ...trustedHeaders, "x-forwarded-proto": "ftp" }],
    ["non-canonical request ID", { ...trustedHeaders, "x-request-id": "not-a-uuid" }],
    ["standard Forwarded conflict", { ...trustedHeaders, forwarded: "for=198.51.100.2;proto=https" }],
  ])("rejects %s without selecting an arbitrary value", (_label, values) => {
    const headers = Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    expect(() => parse(headers)).toThrow("Request routing headers are invalid");
  });

  it("never includes rejected header contents in the public error", () => {
    const sentinel = "routing-secret-sentinel";
    let message = "";
    try {
      parse({ ...trustedHeaders, "x-forwarded-host": `${sentinel}/path` });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("Request routing headers are invalid");
    expect(message).not.toContain(sentinel);
  });
});
