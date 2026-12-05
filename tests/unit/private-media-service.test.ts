import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  privateImageHeaders,
  projectMessageAttachment,
  sanitizeAttachmentAltText,
  verifyStoredImage,
} from "@/server/services/private-media-service";

describe("private media projection and integrity boundary", () => {
  const bytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);
  const checksum = createHash("sha256").update(bytes).digest("hex");

  it("projects only the fixed attachment DTO and hides inventory internals recursively", () => {
    const projected = projectMessageAttachment({
      id: "attachment-id",
      altText: "Architecture diagram",
      position: 1,
      storageObject: {
        id: "opaque-id",
        status: "ATTACHED",
        sanitizerVersion: "v1",
        sizeBytes: 7,
        width: 320,
        height: 200,
        objectKey: "private/secret.webp",
        provider: "s3",
        checksum,
        ownerId: "owner-secret",
      },
    });
    expect(projected).toEqual({
      id: "opaque-id",
      url: "/api/media/opaque-id",
      mimeType: "image/webp",
      fileName: "shared-image.webp",
      sizeBytes: 7,
      width: 320,
      height: 200,
      altText: "Architecture diagram",
      position: 1,
    });
    expect(JSON.stringify(projected)).not.toMatch(/secret|checksum|provider|owner/i);
  });

  it("refuses legacy, deleting, or incomplete objects instead of leaking a partial DTO", () => {
    for (const override of [
      { status: "DELETE_PENDING" },
      { sanitizerVersion: null },
      { width: null },
      { height: null },
    ]) {
      expect(projectMessageAttachment({
        id: "attachment-id", altText: "", position: 0,
        storageObject: { id: "opaque-id", status: "ATTACHED", sanitizerVersion: "v1", sizeBytes: 7, width: 1, height: 1, ...override },
      })).toBeNull();
    }
  });

  it("verifies exact size, checksum, and WebP content type before returning bytes", () => {
    expect(() => verifyStoredImage({ sizeBytes: 7, checksum }, { data: bytes, contentType: "image/webp" })).not.toThrow();
    expect(() => verifyStoredImage({ sizeBytes: 8, checksum }, { data: bytes, contentType: "image/webp" })).toThrow();
    expect(() => verifyStoredImage({ sizeBytes: 7, checksum: "0".repeat(64) }, { data: bytes, contentType: "image/webp" })).toThrow();
    expect(() => verifyStoredImage({ sizeBytes: 7, checksum }, { data: bytes, contentType: "image/png" })).toThrow();
  });

  it("returns revocable private response headers with fixed filenames", () => {
    const avatar = privateImageHeaders("PROFILE_AVATAR", 7);
    expect(avatar).toMatchObject({
      "content-type": "image/webp",
      "content-disposition": "inline; filename=\"profile-image.webp\"",
      "cache-control": "private, no-store, max-age=0",
      pragma: "no-cache",
      vary: "Cookie",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "content-length": "7",
    });
    expect(avatar["content-security-policy"]).toContain("default-src 'none'");
  });

  it("rejects overlong alt text instead of silently truncating it", () => {
    expect(sanitizeAttachmentAltText("  Architecture <b>diagram</b>  ")).toBe("Architecture diagram");
    expect(() => sanitizeAttachmentAltText("a".repeat(501))).toThrow();
  });
});
