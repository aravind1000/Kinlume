import { describe, expect, it } from "vitest";
import { enforceCanonicalApiRequest, parseRequestTrustContext } from "@/lib/http/request-trust";
import { trustedBrowserHeaders } from "../e2e/support/request-trust";

describe("isolated browser edge headers", () => {
  it.each(["http://localhost:3100", "http://127.0.0.1:3100", "http://[::1]:3100"])(
    "admits a complete single-edge request for %s with the intended client IP",
    (origin) => {
      const headers = trustedBrowserHeaders("198.51.100.42", origin);
      const request = new Request(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { ...headers, origin },
      });
      const context = parseRequestTrustContext(request, { mode: "single" });
      expect(context).toMatchObject({ clientIp: "198.51.100.42", origin, host: new URL(origin).host, protocol: "http" });
      expect(headers["x-real-ip"]).toBe(headers["x-forwarded-for"]);
      expect(context.requestId).toBe(headers["x-request-id"]);
      expect(() => enforceCanonicalApiRequest(request, context, origin)).not.toThrow();
    },
  );

  it("keeps identities distinct and gives each header bundle a fresh request ID", () => {
    const first = trustedBrowserHeaders("198.51.100.10", "http://localhost:3100");
    const second = trustedBrowserHeaders("198.51.100.11", "http://localhost:3100");
    expect(first["x-forwarded-for"]).not.toBe(second["x-forwarded-for"]);
    expect(first["x-request-id"]).not.toBe(second["x-request-id"]);
  });

  it.each(["https://app.example", "http://localhost:3100/path", "http://user:password@localhost:3100"])(
    "refuses synthetic edge headers for an unguarded origin %s",
    (origin) => expect(() => trustedBrowserHeaders("198.51.100.42", origin)).toThrow(/HTTP loopback/),
  );

  it("rejects multi-hop or invalid client identities", () => {
    for (const ip of ["198.51.100.42, 198.51.100.43", "unknown", ""]) {
      expect(() => trustedBrowserHeaders(ip, "http://localhost:3100")).toThrow(/one valid client IP/);
    }
  });
});
