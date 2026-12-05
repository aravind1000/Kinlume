import { describe, expect, it } from "vitest";
import { signalCommentCreateSchema, signalCreateSchema, signalFeedQuerySchema, signalRepostSchema, signalUpdateSchema } from "@/lib/validation/feed";

describe("Signals request validation", () => {
  it("normalizes plain text and unique bounded topics", () => {
    expect(signalCreateSchema.parse({ body: " <b>Building a useful product</b> ", topics: ["Design", "design", " AI "] })).toMatchObject({ body: "Building a useful product", kind: "UPDATE", topics: ["design", "ai"], visibility: "PUBLIC" });
    expect(signalCreateSchema.safeParse({ body: "An update", topics: ["a", "b", "c", "d", "e", "f"] }).success).toBe(false);
  });
  it.each(["javascript:alert(1)", "data:text/html,hello", "ftp://example.org/test", "https://user:secret@example.org", "not a url", "https://example.org/a\npath"])("rejects unsafe or malformed links without throwing: %s", (linkUrl) => {
    expect(signalCreateSchema.safeParse({ body: "A useful link", linkUrl }).success).toBe(false);
  });
  it("accepts safe external links without fetching them", () => {
    expect(signalCreateSchema.parse({ body: "Research notes", linkUrl: "https://example.org/notes?q=design" }).linkUrl).toBe("https://example.org/notes?q=design");
  });
  it("does not let writers spoof authors, engagement or internal audiences", () => {
    expect(signalCreateSchema.safeParse({ body: "An update", authorId: "other-person" }).success).toBe(false);
    expect(signalCreateSchema.safeParse({ body: "An update", visibility: "MATCHING_ONLY" }).success).toBe(false);
    expect(signalUpdateSchema.safeParse({ reactionCount: 40 }).success).toBe(false);
    expect(signalUpdateSchema.safeParse({}).success).toBe(false);
  });
  it("rejects content reduced to nothing by sanitization and excessive lengths", () => {
    expect(signalCreateSchema.safeParse({ body: "<b></b>" }).success).toBe(false);
    expect(signalCommentCreateSchema.safeParse({ body: "a".repeat(3_001) }).success).toBe(false);
  });
  it("allows state-only updates without silently replacing the body or audience", () => {
    expect(signalUpdateSchema.parse({ commentsLocked: true })).toEqual({ commentsLocked: true });
    expect(signalUpdateSchema.parse({ linkUrl: null })).toEqual({ linkUrl: null });
    expect(signalRepostSchema.parse({})).toEqual({});
  });
  it("bounds page size and accepts only the purposeful feed views", () => {
    expect(signalFeedQuerySchema.parse({})).toEqual({ view: "all", limit: 15 });
    expect(signalFeedQuerySchema.parse({ view: "help", kind: "OFFER", limit: "10" })).toMatchObject({ view: "help", kind: "OFFER", limit: 10 });
    expect(signalFeedQuerySchema.safeParse({ limit: "1000" }).success).toBe(false);
    expect(signalFeedQuerySchema.safeParse({ view: "private" }).success).toBe(false);
  });
  it("accepts only unique bounded staged image references, not storage keys", () => {
    expect(signalCreateSchema.parse({ body: "Project progress", images: [{ id: "image-1", altText: "<b>Our prototype</b>" }] }).images).toEqual([{ id: "image-1", altText: "Our prototype" }]);
    expect(signalCreateSchema.safeParse({ body: "Project progress", images: [{ id: "same" }, { id: "same" }] }).success).toBe(false);
    expect(signalCreateSchema.safeParse({ body: "Project progress", images: Array.from({ length: 5 }, (_, index) => ({ id: `image-${index}` })) }).success).toBe(false);
    expect(signalCreateSchema.safeParse({ body: "Project progress", images: [{ id: "image-1", storageKey: "another-user/private" }] }).success).toBe(false);
    expect(signalUpdateSchema.parse({ images: [] })).toEqual({ images: [] });
  });
});
