import { isMessageFileMime, MESSAGE_FILE_TYPES } from "@/domain/message-attachments";
import type { ChatAttachment } from "./types";

export const MESSAGE_UPLOAD_ACCEPT = ["image/jpeg", "image/png", "image/webp", ...Object.keys(MESSAGE_FILE_TYPES), "audio/x-wav", "audio/x-m4a", ".wav", ".m4a"].join(",");
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
export function attachmentUploadError(file: Pick<File, "type" | "size">): string | null {
  const mimeType = file.type === "audio/x-wav" ? "audio/wav" : file.type === "audio/x-m4a" ? "audio/mp4" : file.type;
  const maxBytes = imageTypes.has(mimeType) ? 8 * 1024 * 1024 : isMessageFileMime(mimeType) ? MESSAGE_FILE_TYPES[mimeType].maxBytes : 0;
  if (!maxBytes) return "Choose a JPEG, PNG, WebP, PDF, MP3, OGG, WAV, M4A, MP4, or WebM file.";
  if (file.size <= 0) return "This file is empty. Choose another file.";
  if (file.size > maxBytes) return `This file is too large. The limit for this type is ${maxBytes / (1024 * 1024)} MiB.`;
  return null;
}

/** Only authenticated same-origin media routes can enter message or upload UI. */
export function validPrivateMedia(value: Record<string, unknown>): boolean {
  if (typeof value.id !== "string" || !value.id || value.id.length > 191
    || value.url !== `/api/media/${encodeURIComponent(value.id)}`
    || typeof value.sizeBytes !== "number" || !Number.isInteger(value.sizeBytes) || value.sizeBytes < 1) return false;
  if (value.mimeType === "image/webp") {
    return value.fileName === "shared-image.webp" && value.sizeBytes <= 2 * 1024 * 1024
      && typeof value.width === "number" && Number.isInteger(value.width) && value.width > 0 && value.width <= 2048
      && typeof value.height === "number" && Number.isInteger(value.height) && value.height > 0 && value.height <= 2048;
  }
  return typeof value.mimeType === "string" && isMessageFileMime(value.mimeType)
    && value.sizeBytes <= MESSAGE_FILE_TYPES[value.mimeType].maxBytes
    && value.width === null && value.height === null
    && typeof value.fileName === "string" && value.fileName.trim().length > 0 && value.fileName.length <= 200
    && !/[\u0000-\u001f\u007f/\\]/u.test(value.fileName);
}

export type UploadedMessageAttachment = Pick<ChatAttachment, "id" | "mimeType" | "sizeBytes" | "width" | "height" | "fileName"> & { previewUrl: string; expiresAt: string };
export function parseUploadedMessageAttachment(value: unknown): UploadedMessageAttachment | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!validPrivateMedia({ ...record, url: record.previewUrl }) || typeof record.expiresAt !== "string" || !Number.isFinite(Date.parse(record.expiresAt))) return null;
  return record as UploadedMessageAttachment;
}

export function attachmentSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB` : `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}
