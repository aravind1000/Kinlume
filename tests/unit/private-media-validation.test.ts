import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeError } from "@/lib/http/errors";
import * as sanitizer from "@/server/services/image-sanitizer";
import { replaceAvatar } from "@/server/services/private-media-service";
import type { StorageProvider } from "@/server/providers/storage";

const database = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: database.transaction } }));

const provider = {
  name: "test-storage",
  upload: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
} satisfies StorageProvider;
const corruptPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("private upload image validation", () => {
  it("returns a safe client error for PNG decoding failure before persistence or storage", async () => {
    const result = await replaceAvatar("member-1", { data: corruptPng, mimeType: "image/png" }, provider).catch(normalizeError);

    expect(result).toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "This image is invalid or unsupported. Choose another JPEG, PNG, or WebP file.",
    });
    expect(database.transaction).not.toHaveBeenCalled();
    expect(provider.put).not.toHaveBeenCalled();
  });

  it("does not expose decoder details carried by a typed validation failure", async () => {
    vi.spyOn(sanitizer, "sanitizeImage").mockRejectedValueOnce(new sanitizer.ImageSanitizationError("MALFORMED_IMAGE", "private decoder details"));
    const result = await replaceAvatar("member-1", { data: corruptPng, mimeType: "image/png" }, provider).catch(normalizeError);

    expect(result).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    expect(JSON.stringify(result)).not.toContain("private decoder details");
  });

  it.each([
    new sanitizer.ImageSanitizationError("SANITIZER_BUSY"),
    new Error("Infrastructure unavailable"),
  ])("preserves non-validation failure handling: %s", async (error) => {
    vi.spyOn(sanitizer, "sanitizeImage").mockRejectedValueOnce(error);

    await expect(replaceAvatar("member-1", { data: corruptPng, mimeType: "image/png" }, provider)).rejects.toBe(error);
    expect(database.transaction).not.toHaveBeenCalled();
    expect(provider.put).not.toHaveBeenCalled();
  });
});
