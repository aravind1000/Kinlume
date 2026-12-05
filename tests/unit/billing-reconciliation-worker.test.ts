import { ApiError } from "@/lib/http/errors";
import {
  billingRetryDelayMs,
  classifyBillingFailure,
  toBillingWorkerJsonSummary,
  type BillingWorkerSummary,
} from "@/server/workers/billing-reconciliation-worker";

describe("billing reconciliation worker safety helpers", () => {
  it("uses deterministic bounded retry scheduling so poison work cannot hot-loop", () => {
    expect(billingRetryDelayMs("receipt-1", 1)).toBe(billingRetryDelayMs("receipt-1", 1));
    expect(billingRetryDelayMs("receipt-1", 4)).toBeGreaterThan(billingRetryDelayMs("receipt-1", 1));
    expect(billingRetryDelayMs("receipt-1", 40)).toBeLessThanOrEqual(6 * 60 * 60_000);
  });

  it("quarantines permanent provider failures and the eighth failed attempt", () => {
    expect(classifyBillingFailure(new ApiError(400, "VALIDATION_ERROR", "bad provider record"), 1)).toEqual({ code: "PROVIDER_REJECTED", retryable: false });
    expect(classifyBillingFailure(new ApiError(503, "PROVIDER_ERROR", "unavailable"), 1)).toEqual({ code: "PROVIDER_UNAVAILABLE", retryable: true });
    expect(classifyBillingFailure(new Error("poison"), 8)).toEqual({ code: "ATTEMPT_LIMIT", retryable: false });
  });

  it("serializes fencing tokens and aggregate error codes without bigint or raw errors", () => {
    const summary: BillingWorkerSummary = {
      state: "SUCCEEDED",
      mode: "apply",
      leaseAcquired: true,
      fencingToken: 9n,
      receiptsChecked: 1,
      subscriptionsChecked: 2,
      checkoutsChecked: 3,
      applied: 2,
      ignored: 1,
      quarantined: 1,
      retried: 1,
      stale: 0,
      pending: 4,
      continuationRequired: false,
      errors: new Map([["PROVIDER_UNAVAILABLE", 2]]),
    };
    const json = toBillingWorkerJsonSummary(summary);
    expect(json.fencingToken).toBe("9");
    expect(json.errors).toEqual({ PROVIDER_UNAVAILABLE: 2 });
    expect(() => JSON.stringify(json)).not.toThrow();
  });
});
