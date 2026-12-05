import { createHash } from "node:crypto";
import { ApiError, badRequest } from "@/lib/http/errors";
import { MESSAGE_FILE_TYPES, isMessageFileMime, type MessageFileMime } from "@/domain/message-attachments";

export const MESSAGE_FILE_VALIDATION_VERSION = "kinlume-file-signature-v1";

export function safeAttachmentName(name: string, mimeType: MessageFileMime): string {
  const base = name.normalize("NFKC").split(/[\\/]/).at(-1) ?? "attachment";
  const stem = Array.from(base.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} _().-]/gu, "").replace(/^[. ]+|[. ]+$/g, "")).slice(0, 90).join("") || "attachment";
  return `${stem}.${MESSAGE_FILE_TYPES[mimeType].extension}`;
}

function mp4HasTrack(bytes: Buffer, handler: "soun" | "vide"): boolean {
  let boxes = 0;
  let found = false;
  const scan = (start: number, end: number, depth: number) => {
    let offset = start;
    while (offset < end) {
      if (++boxes > 10000 || end - offset < 8) throw badRequest("Invalid media container");
      let size = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      let header = 8;
      if (size === 1) {
        if (end - offset < 16) throw badRequest("Invalid media container");
        const large = bytes.readBigUInt64BE(offset + 8);
        if (large > BigInt(end - offset)) throw badRequest("Invalid media container");
        size = Number(large); header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) throw badRequest("Invalid media container");
      const body = offset + header;
      if (type === "hdlr" && depth === 3 && size >= header + 12 && bytes.toString("ascii", body + 8, body + 12) === handler) found = true;
      if ((depth === 0 && type === "moov") || (depth === 1 && type === "trak") || (depth === 2 && type === "mdia")) scan(body, offset + size, depth + 1);
      offset += size;
    }
  };
  scan(0, bytes.length, 0);
  return found;
}

/** Format checks are not a malware scan. Documents are always served as downloads. */
export function validateMessageFile(upload: { data: Uint8Array; mimeType: string; fileName: string }) {
  if (!isMessageFileMime(upload.mimeType)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Choose a supported PDF, audio or video file");
  const mimeType = upload.mimeType;
  const bytes = Buffer.from(upload.data);
  if (!bytes.length || bytes.length > MESSAGE_FILE_TYPES[mimeType].maxBytes) throw new ApiError(413, "BAD_REQUEST", "The attachment exceeds its file size limit");
  const head = bytes.toString("latin1", 0, Math.min(bytes.length, 1024));
  let valid = false;
  if (mimeType === "application/pdf") {
    const tail = bytes.toString("latin1", Math.max(0, bytes.length - 1024));
    valid = /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(head) && /%%EOF\s*$/.test(tail);
    // Reject common active/embedded document features, including escaped PDF names.
    const names = bytes.toString("latin1").replace(/#([0-9a-f]{2})/gi, (_, value: string) => String.fromCharCode(Number.parseInt(value, 16)));
    if (/\/(?:JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|RichMedia|XFA|Encrypt)\b/i.test(names)) throw badRequest("Active, embedded or encrypted PDF content is not supported");
  } else if (mimeType === "audio/wav") {
    valid = bytes.length >= 44 && head.startsWith("RIFF") && head.slice(8, 12) === "WAVE" && bytes.readUInt32LE(4) + 8 === bytes.length && head.includes("fmt ") && bytes.includes(Buffer.from("data"));
  } else if (mimeType === "audio/ogg") {
    valid = bytes.length >= 32 && head.startsWith("OggS\x00") && (head.includes("OpusHead") || head.includes("\x01vorbis"));
  } else if (mimeType === "audio/mpeg") {
    let offset = 0;
    if (head.startsWith("ID3") && bytes.length >= 10) {
      if ([6, 7, 8, 9].some((index) => (bytes[index]! & 0x80) !== 0)) throw badRequest("Invalid MP3 metadata");
      offset = 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!);
      if (bytes[5]! & 0x10) offset += 10;
    }
    valid = bytes.length > offset + 4 && bytes[offset] === 0xff && (bytes[offset + 1]! & 0xe0) === 0xe0
      && (bytes[offset + 1]! & 0x18) !== 0x08 && (bytes[offset + 1]! & 0x06) !== 0
      && (bytes[offset + 2]! & 0xf0) !== 0 && (bytes[offset + 2]! & 0xf0) !== 0xf0 && (bytes[offset + 2]! & 0x0c) !== 0x0c;
  } else if (mimeType === "audio/mp4" || mimeType === "video/mp4") {
    valid = bytes.length >= 24 && head.slice(4, 8) === "ftyp" && mp4HasTrack(bytes, mimeType === "audio/mp4" ? "soun" : "vide");
  } else if (mimeType === "video/webm") {
    valid = bytes.length >= 32 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && head.includes("webm");
  }
  if (!valid) throw badRequest("The file content does not match a supported attachment format");
  return { bytes, mimeType, fileName: safeAttachmentName(upload.fileName, mimeType), sizeBytes: bytes.length,
    checksum: createHash("sha256").update(bytes).digest("hex"), sanitizerVersion: MESSAGE_FILE_VALIDATION_VERSION,
    extension: MESSAGE_FILE_TYPES[mimeType].extension, width: null, height: null };
}
