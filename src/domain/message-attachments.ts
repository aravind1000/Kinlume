const MiB = 1024 * 1024;
export const MESSAGE_FILE_TYPES = {
  "application/pdf": { extension: "pdf", maxBytes: 10 * MiB, kind: "document" },
  "audio/mpeg": { extension: "mp3", maxBytes: 15 * MiB, kind: "audio" },
  "audio/ogg": { extension: "ogg", maxBytes: 15 * MiB, kind: "audio" },
  "audio/wav": { extension: "wav", maxBytes: 15 * MiB, kind: "audio" },
  "audio/mp4": { extension: "m4a", maxBytes: 15 * MiB, kind: "audio" },
  "video/mp4": { extension: "mp4", maxBytes: 25 * MiB, kind: "video" },
  "video/webm": { extension: "webm", maxBytes: 25 * MiB, kind: "video" },
} as const;
export type MessageFileMime = keyof typeof MESSAGE_FILE_TYPES;
export const MAX_MESSAGE_FILE_BYTES = 25 * MiB;
export function isMessageFileMime(value: string): value is MessageFileMime {
  return Object.hasOwn(MESSAGE_FILE_TYPES, value);
}
