import { ApiError, badRequest } from "@/lib/http/errors";
import { readRequestBody } from "@/lib/security/request";
import type { AcceptedImageMime } from "./image-sanitizer";
import { isMessageFileMime, MESSAGE_FILE_TYPES, MAX_MESSAGE_FILE_BYTES } from "@/domain/message-attachments";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const imageTypes = new Set<AcceptedImageMime>(["image/jpeg", "image/png", "image/webp"]);

export async function parseSingleImageUpload(request: Request): Promise<{ data: Uint8Array; mimeType: AcceptedImageMime }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data;")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be multipart/form-data");
  }
  const body = await readRequestBody(request, MAX_IMAGE_BYTES + MAX_MULTIPART_OVERHEAD_BYTES);
  let form: FormData;
  try {
    form = await new Response(body.buffer as ArrayBuffer, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw badRequest("Upload request must contain valid multipart form data");
  }
  const entries = [...form.entries()];
  if (entries.length !== 1 || entries[0]?.[0] !== "file" || !(entries[0][1] instanceof File)) {
    throw badRequest("Upload exactly one file field without additional metadata");
  }
  const file = entries[0][1];
  if (!imageTypes.has(file.type as AcceptedImageMime)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Only JPEG, PNG, and WebP images are supported");
  }
  if (file.size < 1 || file.size > MAX_IMAGE_BYTES) {
    throw new ApiError(413, "BAD_REQUEST", "Images must be between 1 byte and 8 MiB");
  }
  return { data: new Uint8Array(await file.arrayBuffer()), mimeType: file.type as AcceptedImageMime };
}

export async function parseSingleMessageUpload(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data;")) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be multipart/form-data");
  const body = await readRequestBody(request, MAX_MESSAGE_FILE_BYTES + MAX_MULTIPART_OVERHEAD_BYTES);
  let form: FormData;
  try { form = await new Response(body.buffer as ArrayBuffer, { headers: { "content-type": contentType } }).formData(); }
  catch { throw badRequest("Upload request must contain valid multipart form data"); }
  const entries = [...form.entries()];
  if (entries.length !== 1 || entries[0]?.[0] !== "file" || !(entries[0][1] instanceof File)) throw badRequest("Upload exactly one file field without additional metadata");
  const file = entries[0][1];
  const mimeType = file.type === "audio/x-wav" ? "audio/wav" : file.type === "audio/x-m4a" ? "audio/mp4" : file.type;
  const limit = imageTypes.has(mimeType as AcceptedImageMime) ? MAX_IMAGE_BYTES : isMessageFileMime(mimeType) ? MESSAGE_FILE_TYPES[mimeType].maxBytes : 0;
  if (!limit) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Choose a JPEG, PNG, WebP, PDF, MP3, OGG, WAV, M4A, MP4 or WebM file");
  if (!file.size || file.size > limit) throw new ApiError(413, "BAD_REQUEST", `This file must be between 1 byte and ${limit / 1024 / 1024} MiB`);
  return { data: new Uint8Array(await file.arrayBuffer()), mimeType, fileName: file.name };
}
