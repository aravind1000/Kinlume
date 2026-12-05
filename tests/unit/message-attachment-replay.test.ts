import { describe, expect, it } from "vitest";
import { messageCreationInputDigest } from "@/server/services/messaging-service";

describe("attachment message replay identity", () => {
  const base = {
    body: "Caption",
    replyToId: "reply-id",
    attachments: [
      { id: "object-a", altText: "Diagram A" },
      { id: "object-b", altText: "Diagram B" },
    ],
  };

  it("binds body, reply, ordered object IDs, and alt text", () => {
    const digest = messageCreationInputDigest(base);
    expect(messageCreationInputDigest({ ...base })).toBe(digest);
    expect(messageCreationInputDigest({ ...base, body: "Other" })).not.toBe(digest);
    expect(messageCreationInputDigest({ ...base, replyToId: undefined })).not.toBe(digest);
    expect(messageCreationInputDigest({ ...base, attachments: [...base.attachments].reverse() })).not.toBe(digest);
    expect(messageCreationInputDigest({ ...base, attachments: [{ id: "object-a", altText: "Different" }, base.attachments[1]!] })).not.toBe(digest);
  });
});
