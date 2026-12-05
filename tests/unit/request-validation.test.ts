import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiError, normalizeError } from "@/lib/http/errors";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { getEnv } from "@/lib/config/env";

describe("request validation error boundaries", () => {
  it("returns a detailed 422 only when the request body is invalid", async () => {
    const request = new Request("http://localhost/api/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });

    try {
      await parseJson(request, z.object({ name: z.string().min(1) }));
      throw new Error("Expected parseJson to reject the request");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        status: 422,
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
      });
      expect((error as ApiError).details).toBeDefined();
    }
  });

  it("does not mislabel an internal structured-output error as a bad request", () => {
    const result = z.object({ name: z.string().min(1) }).safeParse({ name: "" });
    expect(result.success).toBe(false);
    if (result.success) return;

    expect(normalizeError(result.error)).toMatchObject({
      status: 502,
      code: "PROVIDER_ERROR",
      message: "A structured provider response was invalid",
    });
  });

  it("rejects JSON bodies larger than the shared one-megabyte boundary", async () => {
    const request = new Request("http://localhost/api/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "x".repeat(1024 * 1024) }),
    });

    await expect(parseJson(request, z.object({ value: z.string() }))).rejects.toMatchObject({
      status: 413,
      code: "BAD_REQUEST",
    });
  });

  it("requires a trustworthy source for state-changing browser requests", () => {
    expect(() => enforceSameOrigin(new Request("http://localhost:3000/api/example", { method: "POST" })))
      .toThrowError(/origin is not allowed/i);

    expect(() => enforceSameOrigin(new Request("http://localhost:3000/api/example", {
      method: "POST",
      headers: { referer: `${getEnv().NEXTAUTH_URL}/settings/profile` },
    }))).not.toThrow();
  });
});
