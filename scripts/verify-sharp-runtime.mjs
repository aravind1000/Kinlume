import { createHash } from "node:crypto";
import sharp from "sharp";

const width = 32;
const height = 24;
const pixels = Buffer.alloc(width * height * 4);
for (let offset = 0; offset < pixels.length; offset += 4) {
  pixels[offset] = (offset / 4) % 255;
  pixels[offset + 1] = 96;
  pixels[offset + 2] = 180;
  pixels[offset + 3] = 255;
}

const source = await sharp(pixels, { raw: { width, height, channels: 4 } })
  .jpeg({ quality: 90 })
  .withMetadata({ orientation: 6 })
  .toBuffer();
const sanitized = await sharp(source, {
  failOn: "warning",
  limitInputPixels: 25_000_000,
  sequentialRead: true,
})
  .rotate()
  .toColourspace("srgb")
  .resize({ width: 2_048, height: 2_048, fit: "inside", withoutEnlargement: true })
  .webp({ quality: 82, effort: 4 })
  .toBuffer();
const metadata = await sharp(sanitized, { failOn: "warning", limitInputPixels: 25_000_000 }).metadata();

if (
  metadata.format !== "webp"
  || !metadata.width || !metadata.height
  || sanitized.byteLength < 1 || sanitized.byteLength > 2 * 1024 * 1024
  || metadata.pages && metadata.pages > 1
  || metadata.exif || metadata.icc || metadata.iptc || metadata.xmp
) {
  throw new Error("Sharp runtime sanitization contract failed");
}

console.log(JSON.stringify({
  task: "private-media.sharp-runtime-smoke",
  format: metadata.format,
  width: metadata.width,
  height: metadata.height,
  sizeBytes: sanitized.byteLength,
  checksum: createHash("sha256").update(sanitized).digest("hex"),
}));
