import { describe, expect, it } from "vitest";
import { referralInviteSchema } from "@/lib/validation/account";

describe("bounded referral invitation input", () => {
  it("trims before validation and normalizes the email", () => {
    expect(referralInviteSchema.parse({ email: "  Member@Example.com  " })).toEqual({ email: "member@example.com" });
  });
  it.each(["bad email", "", `${"x".repeat(244)}@example.com`, "member@example.com\r\nBcc:someone@example.com"])("rejects invalid or oversized input %s", (email) => {
    expect(referralInviteSchema.safeParse({ email }).success).toBe(false);
  });
  it("does not accept client-supplied reward or ownership fields", () => {
    expect(referralInviteSchema.safeParse({ email: "member@example.com", rewardType: "PRO_TRIAL" }).success).toBe(false);
  });
});
