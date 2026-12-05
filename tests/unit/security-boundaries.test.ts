import { describe, expect, it } from "vitest";
import { profilePatchSchema } from "@/lib/validation/profile";
import { publicActorWhere } from "@/server/services/user-eligibility";
import { rateLimitKey, rateLimitSubjectKey } from "@/lib/security/rate-limit";
import { canReadProfileUpload } from "@/server/services/storage-access";
import { getLocalStorageRoot } from "@/server/providers/storage";
import path from "node:path";

describe("security boundary helpers", () => {
  it("scopes pending-report suppression to the current viewer", () => {
    const where = publicActorWhere("viewer-123");
    expect(where.receivedReports).toMatchObject({
      none: {
        reporterId: "viewer-123",
        status: { in: ["OPEN", "REVIEWING"] },
      },
    });
  });

  it("rejects arbitrary profile privacy keys instead of creating unbounded rows", () => {
    expect(profilePatchSchema.safeParse({ fieldPrivacy: { biography_typo: "PRIVATE" } }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ fieldPrivacy: { bio: "PRIVATE", location: "MATCHING_ONLY" } }).success).toBe(true);
  });

  it("does not allow member-controlled profile payloads to assign an avatar URL", () => {
    expect(profilePatchSchema.safeParse({ avatarUrl: "https://attacker.example/avatar.svg" }).success).toBe(false);
    expect(profilePatchSchema.safeParse({ avatarUrl: null }).success).toBe(false);
  });

  it("does not retain raw account identifiers in secondary rate-limit keys", () => {
    const key = rateLimitSubjectKey("auth-login-failure-account", "person@example.com");
    expect(key).toMatch(/^auth-login-failure-account:subject:[a-f0-9]{64}$/);
    expect(key).not.toContain("person@example.com");
  });

  it("does not accept arbitrary forwarded text as a distinct client IP", () => {
    const first = new Request("http://localhost", { headers: { "x-forwarded-for": "attacker-value-one" } });
    const second = new Request("http://localhost", { headers: { "x-forwarded-for": "attacker-value-two" } });
    expect(rateLimitKey(first, "login")).toBe("login:unknown");
    expect(rateLimitKey(second, "login")).toBe("login:unknown");
  });

  it("never selects an arbitrary address from a forwarded chain", () => {
    const request = new Request("http://localhost", { headers: { "x-forwarded-for": "198.51.100.99, 203.0.113.10" } });
    expect(rateLimitKey(request, "login")).toBe("login:unknown");
  });

  it("keeps private profile uploads behind owner-aware authorization", () => {
    expect(canReadProfileUpload({ ownerId: "owner", ownerAccessible: true, visibility: "PRIVATE", connected: false })).toBe(false);
    expect(canReadProfileUpload({ viewerId: "stranger", ownerId: "owner", ownerAccessible: true, visibility: "PRIVATE", connected: false })).toBe(false);
    expect(canReadProfileUpload({ viewerId: "owner", ownerId: "owner", ownerAccessible: true, visibility: "PRIVATE", connected: false })).toBe(true);
    expect(canReadProfileUpload({ viewerId: "friend", ownerId: "owner", ownerAccessible: true, visibility: "CONNECTIONS_ONLY", connected: true })).toBe(true);
  });

  it("stores local uploads outside Next's directly served public tree", () => {
    const applicationRoot = path.resolve("fixture-application");
    const storageRoot = getLocalStorageRoot(applicationRoot);
    const relativeToPublic = path.relative(path.join(applicationRoot, "public"), storageRoot);
    expect(relativeToPublic.startsWith(".." + path.sep)).toBe(true);
    expect(storageRoot).toBe(path.join(applicationRoot, ".nexus-data", "uploads"));
  });
});
