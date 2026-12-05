import { createHash } from "node:crypto";
import sharp from "sharp";

export const SANITIZER_VERSION = "nexion-sharp-webp-v1";

export type AcceptedImageMime = "image/jpeg" | "image/png" | "image/webp";
export type ImageSanitizationErrorCode =
  | "INVALID_SIZE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "MIME_MISMATCH"
  | "MALFORMED_IMAGE"
  | "ANIMATED_IMAGE"
  | "POLYGLOT_IMAGE"
  | "DIMENSION_LIMIT"
  | "OUTPUT_LIMIT"
  | "SANITIZER_BUSY";

export class ImageSanitizationError extends Error {
  constructor(readonly code: ImageSanitizationErrorCode, message = "The image could not be processed safely") {
    super(message);
    this.name = "ImageSanitizationError";
  }
}

export type SanitizedImage = Readonly<{
  bytes: Buffer;
  mimeType: "image/webp";
  width: number;
  height: number;
  sizeBytes: number;
  checksum: string;
  sanitizerVersion: typeof SANITIZER_VERSION;
}>;

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_PIXELS = 25_000_000;
const MAX_DIMENSION = 2_048;
const MAX_ACTIVE_DECODES = 2;
const MAX_QUEUED_DECODES = 16;

let activeDecodes = 0;
const decodeWaiters: Array<(release: () => void) => void> = [];

function releaseDecodeSlot(): void {
  const next = decodeWaiters.shift();
  if (next) {
    next(releaseDecodeSlot);
    return;
  }
  activeDecodes -= 1;
}

function acquireDecodeSlot(): Promise<() => void> {
  if (activeDecodes < MAX_ACTIVE_DECODES) {
    activeDecodes += 1;
    return Promise.resolve(releaseDecodeSlot);
  }
  if (decodeWaiters.length >= MAX_QUEUED_DECODES) {
    throw new ImageSanitizationError("SANITIZER_BUSY", "Image processing is temporarily busy. Please try again shortly.");
  }
  return new Promise((resolve) => decodeWaiters.push(resolve));
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, length).toString("ascii");
}

function inspectPng(bytes: Buffer): void {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 20 || !bytes.subarray(0, 8).equals(signature)) throw new ImageSanitizationError("MALFORMED_IMAGE");
  let offset = 8;
  let index = 0;
  let ended = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) throw new ImageSanitizationError("MALFORMED_IMAGE");
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new ImageSanitizationError("MALFORMED_IMAGE");
    const type = ascii(bytes, offset + 4, 4);
    if (index === 0 && type !== "IHDR") throw new ImageSanitizationError("MALFORMED_IMAGE");
    if (["acTL", "fcTL", "fdAT"].includes(type)) throw new ImageSanitizationError("ANIMATED_IMAGE", "Animated images are not supported");
    offset = end;
    index += 1;
    if (type === "IEND") {
      if (length !== 0) throw new ImageSanitizationError("MALFORMED_IMAGE");
      ended = true;
      break;
    }
  }
  if (!ended) throw new ImageSanitizationError("MALFORMED_IMAGE");
  if (offset !== bytes.length) throw new ImageSanitizationError("POLYGLOT_IMAGE", "Images with trailing data are not supported");
}

function webpChunks(bytes: Buffer): string[] {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") {
    throw new ImageSanitizationError("MALFORMED_IMAGE");
  }
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) {
    throw new ImageSanitizationError("POLYGLOT_IMAGE", "Images with trailing or truncated data are not supported");
  }
  let offset = 12;
  const chunks: string[] = [];
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new ImageSanitizationError("MALFORMED_IMAGE");
    const type = ascii(bytes, offset, 4);
    const length = bytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const end = dataStart + length;
    const paddedEnd = end + (length % 2);
    if (end > bytes.length || paddedEnd > bytes.length) throw new ImageSanitizationError("MALFORMED_IMAGE");
    if (type === "VP8X" && length >= 1 && (bytes[dataStart]! & 0x02) !== 0) {
      throw new ImageSanitizationError("ANIMATED_IMAGE", "Animated images are not supported");
    }
    if (["ANIM", "ANMF"].includes(type)) throw new ImageSanitizationError("ANIMATED_IMAGE", "Animated images are not supported");
    chunks.push(type);
    offset = paddedEnd;
  }
  if (offset !== bytes.length || chunks.length === 0) throw new ImageSanitizationError("MALFORMED_IMAGE");
  return chunks;
}

function inspectJpeg(bytes: Buffer): void {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new ImageSanitizationError("MALFORMED_IMAGE");
  if (bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
    const hasEoi = bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) >= 0;
    throw new ImageSanitizationError(hasEoi ? "POLYGLOT_IMAGE" : "MALFORMED_IMAGE", hasEoi ? "Images with trailing data are not supported" : undefined);
  }
}

function inspectContainer(bytes: Buffer, declaredMime: AcceptedImageMime): "jpeg" | "png" | "webp" {
  let detected: "jpeg" | "png" | "webp" | null = null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) detected = "jpeg";
  else if (bytes[0] === 137 && ascii(bytes, 1, 3) === "PNG") detected = "png";
  else if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") detected = "webp";
  if (!detected) throw new ImageSanitizationError("MALFORMED_IMAGE");
  const expected: Record<AcceptedImageMime, typeof detected> = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" };
  if (detected !== expected[declaredMime]) throw new ImageSanitizationError("MIME_MISMATCH", "The declared image type does not match its contents");
  if (detected === "jpeg") inspectJpeg(bytes);
  else if (detected === "png") inspectPng(bytes);
  else webpChunks(bytes);
  return detected;
}

function validateSanitizedOutput(bytes: Buffer): void {
  if (bytes.byteLength > MAX_OUTPUT_BYTES) throw new ImageSanitizationError("OUTPUT_LIMIT", "The processed image is too large");
  const chunks = webpChunks(bytes);
  if (chunks.some((type) => ["EXIF", "ICCP", "XMP ", "ANIM", "ANMF"].includes(type))) {
    throw new ImageSanitizationError("MALFORMED_IMAGE", "The processed image retained unsupported metadata");
  }
}

export async function sanitizeImage(data: Uint8Array, declaredMime: AcceptedImageMime): Promise<SanitizedImage> {
  if (!(data instanceof Uint8Array) || data.byteLength < 1 || data.byteLength > MAX_INPUT_BYTES) {
    throw new ImageSanitizationError("INVALID_SIZE", "Images must be between 1 byte and 8 MiB");
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(declaredMime)) {
    throw new ImageSanitizationError("UNSUPPORTED_MEDIA_TYPE", "Only JPEG, PNG, and WebP images are supported");
  }
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const detected = inspectContainer(bytes, declaredMime);
  const release = await acquireDecodeSlot();
  try {
    const decoder = sharp(bytes, {
      autoOrient: true,
      failOn: "warning",
      limitInputPixels: MAX_INPUT_PIXELS,
      limitInputChannels: 4,
      sequentialRead: true,
      pages: 1,
    }).timeout({ seconds: 5 });
    const metadata = await decoder.metadata();
    if (metadata.format !== detected) throw new ImageSanitizationError("MIME_MISMATCH");
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_INPUT_PIXELS) {
      throw new ImageSanitizationError("DIMENSION_LIMIT", "The image dimensions are too large");
    }
    if ((metadata.pages ?? 1) !== 1) throw new ImageSanitizationError("ANIMATED_IMAGE", "Animated images are not supported");

    const output = await decoder
      .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
      .toColorspace("srgb")
      .webp({ quality: 82, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    validateSanitizedOutput(output.data);
    if (!output.info.width || !output.info.height || output.info.width > MAX_DIMENSION || output.info.height > MAX_DIMENSION) {
      throw new ImageSanitizationError("DIMENSION_LIMIT");
    }
    return {
      bytes: output.data,
      mimeType: "image/webp",
      width: output.info.width,
      height: output.info.height,
      sizeBytes: output.data.byteLength,
      checksum: createHash("sha256").update(output.data).digest("hex"),
      sanitizerVersion: SANITIZER_VERSION,
    };
  } catch (error) {
    if (error instanceof ImageSanitizationError) throw error;
    throw new ImageSanitizationError("MALFORMED_IMAGE");
  } finally {
    release();
  }
}
