import { describe, expect, it } from "vitest";
import { messageSchema } from "@/lib/validation/messaging";

const mutationId = "11111111-1111-4111-8111-111111111111";

describe("image-bearing message input", () => {
  it("accepts an image-only message and defaults legacy callers to no attachments", () => {
    expect(messageSchema.parse({ body: "", clientMutationId: mutationId, attachments: [{ id: "object-1", altText: "System architecture" }] })).toEqual({
      body: "", clientMutationId: mutationId, attachments: [{ id: "object-1", altText: "System architecture" }],
    });
    expect(messageSchema.parse({ body: "hello", clientMutationId: mutationId })).toMatchObject({ attachments: [] });
  });

  it("rejects empty messages, duplicate objects, more than four images, and overlong alt text", () => {
    expect(messageSchema.safeParse({ body: "", clientMutationId: mutationId, attachments: [] }).success).toBe(false);
    expect(messageSchema.safeParse({ body: "image", clientMutationId: mutationId, attachments: [
      { id: "same", altText: "one" }, { id: "same", altText: "two" },
    ] }).success).toBe(false);
    expect(messageSchema.safeParse({ body: "image", clientMutationId: mutationId, attachments: Array.from({ length: 5 }, (_, index) => ({ id: `object-${index}`, altText: "" })) }).success).toBe(false);
    expect(messageSchema.safeParse({ body: "image", clientMutationId: mutationId, attachments: [{ id: "object", altText: "a".repeat(501) }] }).success).toBe(false);
  });
});
