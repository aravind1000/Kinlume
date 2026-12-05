import { describe, expect, it } from "vitest";
import { EmailProviderError } from "@/server/providers/email";
import {
  classifyEmailDeliveryFailure,
  emailDispatchMembershipMatches,
  emailRetryDelayMs,
  emailWorkerUtcTimestamp,
  providerDispatchIdempotencyKey,
  quietHoursDelayMs,
  toEmailWorkerJsonSummary,
} from "@/server/workers/email-delivery-worker";

describe("email delivery retry policy", () => {
  it("uses deterministic bounded exponential jitter for the same dispatch attempt", () => {
    const first = emailRetryDelayMs("dispatch-a", 3);
    const replay = emailRetryDelayMs("dispatch-a", 3);
    expect(replay).toBe(first);
    expect(first).toBeGreaterThanOrEqual(96_000);
    expect(first).toBeLessThanOrEqual(144_000);
    expect(emailRetryDelayMs("dispatch-a", 99)).toBeLessThanOrEqual(21_600_000);
  });

  it("honors a bounded Retry-After value when it is longer than exponential backoff", () => {
    expect(emailRetryDelayMs("dispatch-a", 1, 3_600_000)).toBeGreaterThanOrEqual(3_600_000);
    expect(emailRetryDelayMs("dispatch-a", 1, Number.MAX_SAFE_INTEGER)).toBe(21_600_000);
  });

  it("dead-letters nonretryable provider rejection immediately and retryable failure at attempt eight", () => {
    expect(classifyEmailDeliveryFailure(new EmailProviderError("REJECTED", false, "unsafe details"), 1)).toEqual({
      code: "PROVIDER_REJECTED",
      retryable: false,
      retryAfterMs: undefined,
    });
    expect(classifyEmailDeliveryFailure(new EmailProviderError("RATE_LIMITED", true, "unsafe details", 20_000), 8)).toEqual({
      code: "ATTEMPT_LIMIT",
      retryable: false,
      retryAfterMs: undefined,
    });
  });

  it("does not leak arbitrary exception messages into persisted error codes", () => {
    expect(classifyEmailDeliveryFailure(new Error("secret@example.com token=raw"), 1)).toEqual({
      code: "UNEXPECTED_FAILURE",
      retryable: true,
      retryAfterMs: undefined,
    });
  });
});

describe("email delivery scheduling and identifiers", () => {
  it("binds queue timestamps explicitly as UTC without changing the represented instant", () => {
    const instant = new Date("2026-09-30T21:31:00.000Z");
    const fragment = emailWorkerUtcTimestamp(instant);
    expect(fragment.sql).toBe("(?::timestamptz AT TIME ZONE 'UTC')");
    expect(fragment.values).toEqual([instant]);
  });

  it("rejects frozen dispatch membership whose count or digest no longer matches", () => {
    const jobs = [
      { id: "job-a", inputDigest: "a".repeat(64) },
      { id: "job-b", inputDigest: "b".repeat(64) },
    ];
    const digest = "b126d3b7691969a4b00b7c8db92cdf42edc5b7681717aa3a21feff24c81adaa6";
    expect(emailDispatchMembershipMatches({ memberCount: 2, membershipDigest: digest }, jobs)).toBe(true);
    expect(emailDispatchMembershipMatches({ memberCount: 1, membershipDigest: digest }, jobs)).toBe(false);
    expect(emailDispatchMembershipMatches({ memberCount: 2, membershipDigest: "0".repeat(64) }, jobs)).toBe(false);
  });

  it("defers across overnight quiet hours using the supplied database instant", () => {
    const instant = new Date("2026-01-15T23:30:00.000Z");
    expect(quietHoursDelayMs(instant, "UTC", 22 * 60, 7 * 60)).toBe(7.5 * 60 * 60_000);
    expect(quietHoursDelayMs(new Date("2026-01-15T12:00:00.000Z"), "UTC", 22 * 60, 7 * 60)).toBe(0);
  });

  it("creates a provider-safe hash without exposing a dispatch or membership identifier", () => {
    const value = providerDispatchIdempotencyKey("dispatch-raw-secret", "member-raw-secret");
    expect(value).toMatch(/^nexd_[0-9a-f]{64}$/);
    expect(value).not.toContain("dispatch-raw-secret");
    expect(value).not.toContain("member-raw-secret");
  });
});

describe("email worker summaries", () => {
  it("serializes bigint fences and keeps only aggregate error codes", () => {
    const summary = toEmailWorkerJsonSummary({
      state: "INTERRUPTED",
      leaseAcquired: true,
      fencingToken: 42n,
      dispatchesProcessed: 3,
      sent: 1,
      suppressed: 0,
      superseded: 0,
      deadLettered: 1,
      retried: 1,
      deferred: 0,
      continuationRequired: true,
      errors: new Map([["PROVIDER_TIMEOUT", 1]]),
    });
    expect(summary).toEqual({
      state: "INTERRUPTED",
      leaseAcquired: true,
      fencingToken: "42",
      dispatchesProcessed: 3,
      sent: 1,
      suppressed: 0,
      superseded: 0,
      deadLettered: 1,
      retried: 1,
      deferred: 0,
      continuationRequired: true,
      errors: { PROVIDER_TIMEOUT: 1 },
    });
    expect(() => JSON.stringify(summary)).not.toThrow();
  });

  it("redacts a noncanonical error key instead of serializing arbitrary exception data", () => {
    const summary = toEmailWorkerJsonSummary({
      state: "FAILED",
      leaseAcquired: true,
      fencingToken: 5n,
      dispatchesProcessed: 1,
      sent: 0,
      suppressed: 0,
      superseded: 0,
      deadLettered: 0,
      retried: 0,
      deferred: 0,
      continuationRequired: false,
      errors: new Map([["token=secret@example.test", 1], ["PROVIDER_TIMEOUT", 2]]),
    });
    expect(summary.errors).toEqual({ PROVIDER_TIMEOUT: 2, UNEXPECTED_FAILURE: 1 });
    expect(JSON.stringify(summary)).not.toContain("secret@example.test");
  });
});
