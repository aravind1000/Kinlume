import { createHash } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  ImageSanitizationError,
  SANITIZER_VERSION,
  sanitizeImage,
} from "@/server/services/image-sanitizer";

async function fixture(format: "jpeg" | "png" | "webp", width = 32, height = 24): Promise<Buffer> {
  const pipeline = sharp({
    create: { width, height, channels: 4, background: { r: 30, g: 120, b: 210, alpha: 0.85 } },
  });
  if (format === "jpeg") return pipeline.jpeg().toBuffer();
  if (format === "png") return pipeline.png().toBuffer();
  return pipeline.webp().toBuffer();
}

describe("trusted image sanitizer", () => {
  it.each([
    ["jpeg", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
  ] as const)("decodes %s, strips metadata, and returns verified WebP", async (format, mimeType) => {
    const input = await fixture(format);
    const result = await sanitizeImage(input, mimeType);
    const metadata = await sharp(result.bytes).metadata();

    expect(result).toMatchObject({
      mimeType: "image/webp",
      width: 32,
      height: 24,
      sizeBytes: result.bytes.byteLength,
      sanitizerVersion: SANITIZER_VERSION,
    });
    expect(result.checksum).toBe(createHash("sha256").update(result.bytes).digest("hex"));
    expect(metadata.format).toBe("webp");
    expect(metadata.pages ?? 1).toBe(1);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.iptc).toBeUndefined();
  });

  it("auto-rotates, constrains dimensions, and never enlarges", async () => {
    const large = await fixture("jpeg", 2_400, 1_200);
    const result = await sanitizeImage(large, "image/jpeg");
    expect(result.width).toBe(2_048);
    expect(result.height).toBe(1_024);

    const small = await sanitizeImage(await fixture("png", 20, 10), "image/png");
    expect(small.width).toBe(20);
    expect(small.height).toBe(10);
  });

  it("rejects a declared MIME that disagrees with decoded bytes", async () => {
    await expect(sanitizeImage(await fixture("png"), "image/jpeg")).rejects.toMatchObject({ code: "MIME_MISMATCH" });
  });

  it.each([
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "image/png"],
    [Buffer.from("GIF89a", "ascii"), "image/png"],
    [Buffer.from("%PDF-1.7", "ascii"), "image/jpeg"],
  ] as const)("rejects unsupported or disguised input", async (bytes, mimeType) => {
    await expect(sanitizeImage(bytes, mimeType)).rejects.toBeInstanceOf(ImageSanitizationError);
  });

  it("rejects truncated and trailing polyglot bytes", async () => {
    const jpeg = await fixture("jpeg");
    await expect(sanitizeImage(jpeg.subarray(0, jpeg.length - 8), "image/jpeg")).rejects.toMatchObject({ code: "MALFORMED_IMAGE" });
    await expect(sanitizeImage(Buffer.concat([jpeg, Buffer.from("<script>alert(1)</script>")]), "image/jpeg")).rejects.toMatchObject({ code: "POLYGLOT_IMAGE" });

    const png = await fixture("png");
    await expect(sanitizeImage(Buffer.concat([png, Buffer.from("PK\u0003\u0004")]), "image/png")).rejects.toMatchObject({ code: "POLYGLOT_IMAGE" });
  });

  it("rejects animated WebP instead of silently retaining only its first frame", async () => {
    const animated = await sharp(Buffer.from([
      255, 0, 0, 255,
      0, 255, 0, 255,
    ]), { raw: { width: 1, height: 2, channels: 4, pageHeight: 1 } })
      .webp({ loop: 0 })
      .toBuffer();
    expect((await sharp(animated, { animated: true }).metadata()).pages).toBe(2);
    await expect(sanitizeImage(animated, "image/webp")).rejects.toMatchObject({ code: "ANIMATED_IMAGE" });
  });

  it("rejects empty, over-limit, and unsupported declared media", async () => {
    await expect(sanitizeImage(Buffer.alloc(0), "image/png")).rejects.toMatchObject({ code: "INVALID_SIZE" });
    await expect(sanitizeImage(Buffer.alloc(8 * 1024 * 1024 + 1), "image/png")).rejects.toMatchObject({ code: "INVALID_SIZE" });
    await expect(sanitizeImage(Buffer.from([1]), "image/gif" as "image/png")).rejects.toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("strips embedded EXIF from the sanitized output", async () => {
    const input = await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Artist: "private author" } } })
      .toBuffer();
    expect((await sharp(input).metadata()).exif).toBeDefined();

    const result = await sanitizeImage(input, "image/jpeg");
    expect((await sharp(result.bytes).metadata()).exif).toBeUndefined();
    expect(result.bytes.includes(Buffer.from("private author"))).toBe(false);
  });
});
