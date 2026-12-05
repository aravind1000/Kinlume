import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logging/logger";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("structured logger", () => {
  it("redacts sensitive fields and credentials embedded in text", () => {
    const output = vi.spyOn(console, "info").mockImplementation(() => undefined);

    logger.info("request Bearer visible-token", {
      password: "visible-password",
      nested: { apiKey: "visible-api-key" },
      databaseError: "postgresql://nexus:visible-db-password@db.internal/nexus",
      count: 7,
    });

    const entry = String(output.mock.calls[0]?.[0]);
    expect(entry).toContain("[REDACTED]");
    expect(entry).toContain('"count":7');
    expect(entry).not.toContain("visible-token");
    expect(entry).not.toContain("visible-password");
    expect(entry).not.toContain("visible-api-key");
    expect(entry).not.toContain("visible-db-password");
  });

  it("cannot have its standard fields overwritten by context", () => {
    const output = vi.spyOn(console, "info").mockImplementation(() => undefined);

    logger.info("api.request", { level: "error", message: "untrusted-message" });

    const entry = JSON.parse(String(output.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(entry.level).toBe("info");
    expect(entry.message).toBe("api.request");
  });

  it("drops nested provider bodies, arbitrary strings, header values and exception messages", () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sentinel = "private-sentinel@example.com";
    const error = new Error(`provider payload ${sentinel}`);
    Object.assign(error, { cause: { body: sentinel }, issues: [{ input: sentinel }] });
    logger.error("api.request.failed", {
      error, payload: { response: sentinel }, headers: { "x-api-key": sentinel },
      storage: { objectKey: `members/${sentinel}/avatar.webp` },
      databaseError: `postgresql://user:${sentinel}@db.internal/data`,
      arbitrary: sentinel, requestId: sentinel, path: `/api/profile/${sentinel}?secret=${sentinel}`,
    });
    const entry = String(output.mock.calls[0]?.[0]);
    expect(entry).not.toContain(sentinel);
    expect(entry).not.toContain("provider payload");
    expect(entry).not.toContain("db.internal");
    expect(entry).not.toContain("members/");
    expect(entry).toContain("/api/profile/[id]");
  });
});
