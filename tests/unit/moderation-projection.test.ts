import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http/errors";
import {
  activeRestrictionSet,
  assertModeratedSubjectVisible,
  filterModeratedSubjects,
  moderationSubjectForSource,
  projectModeratedIdentity,
} from "@/server/services/moderation-projection-service";

function database(rows: Array<{ subjectType: string; subjectId: string; active: boolean }>) {
  return {
    contentRestriction: {
      findMany: vi.fn(async () => rows),
      findFirst: vi.fn(async ({ where }: { where: { subjectType: string; subjectId: string; active: boolean } }) =>
        rows.find((row) => row.subjectType === where.subjectType && row.subjectId === where.subjectId && row.active === where.active) ?? null),
    },
  };
}

describe("active moderation restriction projections", () => {
  it("loads only active restrictions for the exact requested subject types", async () => {
    const db = database([
      { subjectType: "MESSAGE", subjectId: "message-1", active: true },
      { subjectType: "EVENT", subjectId: "event-1", active: true },
    ]);
    const restricted = await activeRestrictionSet(["MESSAGE", "EVENT"], db as never);

    expect(restricted.has("MESSAGE", "message-1")).toBe(true);
    expect(restricted.has("EVENT", "event-1")).toBe(true);
    expect(restricted.has("MESSAGE", "event-1")).toBe(false);
    expect(db.contentRestriction.findMany).toHaveBeenCalledWith({
      where: { active: true, subjectType: { in: ["MESSAGE", "EVENT"] } },
      select: { subjectType: true, subjectId: true },
    });
  });

  it("filters exact typed subjects without hiding unrelated records", async () => {
    const db = database([{ subjectType: "CIRCLE_POST", subjectId: "shared-id", active: true }]);
    const restricted = await activeRestrictionSet(["CIRCLE_POST", "CIRCLE_COMMENT"], db as never);
    const posts = filterModeratedSubjects([
      { id: "shared-id", body: "removed" },
      { id: "visible", body: "visible" },
    ], "CIRCLE_POST", restricted);
    const comments = filterModeratedSubjects([{ id: "shared-id", body: "still visible" }], "CIRCLE_COMMENT", restricted);

    expect(posts).toEqual([{ id: "visible", body: "visible" }]);
    expect(comments).toEqual([{ id: "shared-id", body: "still visible" }]);
  });

  it("returns authorization-safe not-found for a restricted detail", async () => {
    const db = database([{ subjectType: "OPPORTUNITY", subjectId: "opportunity-1", active: true }]);
    const error = await assertModeratedSubjectVisible("OPPORTUNITY", "opportunity-1", db as never).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("maps only engagement sources that can represent restrictable content", () => {
    expect(moderationSubjectForSource("MESSAGE")).toBe("MESSAGE");
    expect(moderationSubjectForSource("CIRCLE_POST")).toBe("CIRCLE_POST");
    expect(moderationSubjectForSource("EVENT")).toBe("EVENT");
    expect(moderationSubjectForSource("CIRCLE_MEMBERSHIP")).toBeNull();
    expect(moderationSubjectForSource("REFERRAL")).toBeNull();
  });

  it.each(["USER", "PROFILE"] as const)("redacts an exactly removed %s in nested identity cards", async (subjectType) => {
    const person = { id: "member", profile: { id: "profile", firstName: "Private removed name", avatarUrl: "/api/media/avatar", avatarStorageObjectId: "avatar" } };
    const restricted = await activeRestrictionSet([subjectType], database([{ subjectType, subjectId: subjectType === "USER" ? "member" : "profile", active: true }]) as never);
    expect(projectModeratedIdentity(person, restricted)).toEqual({ id: "member", profile: null });
    expect(person.profile.firstName).toBe("Private removed name");
  });

  it("removes only the restricted avatar while preserving other identity fields", async () => {
    const person = { id: "member", profile: { id: "profile", firstName: "Visible name", avatarUrl: "/api/media/avatar", avatarStorageObjectId: "avatar" } };
    const restricted = await activeRestrictionSet(["STORAGE_OBJECT"], database([{ subjectType: "STORAGE_OBJECT", subjectId: "avatar", active: true }]) as never);
    expect(projectModeratedIdentity(person, restricted)).toMatchObject({ profile: { firstName: "Visible name", avatarUrl: null } });
    expect(person.profile.avatarUrl).toBe("/api/media/avatar");
    expect(projectModeratedIdentity({ ...person, profile: { ...person.profile, avatarStorageObjectId: "other" } }, restricted).profile?.avatarUrl).toBe("/api/media/avatar");
  });
});
