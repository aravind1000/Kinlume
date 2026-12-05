import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mediaByteRange } from "@/lib/http/media-range";
import { MAX_MESSAGE_FILE_BYTES, MESSAGE_FILE_TYPES, isMessageFileMime } from "@/domain/message-attachments";
import { MESSAGE_FILE_VALIDATION_VERSION, safeAttachmentName, validateMessageFile } from "@/server/services/message-file-validation";
import { parseSingleMessageUpload } from "@/server/services/private-media-request";
import { privateFileHeaders, projectMessageAttachment } from "@/server/services/private-media-service";

function box(type: string, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8); header.write(type, 4, "ascii");
  return Buffer.concat([header, body]);
}
function mp4(handler: "vide" | "soun") {
  const track = Buffer.alloc(12); track.write(handler, 8, "ascii");
  return Buffer.concat([box("ftyp", Buffer.from("isom0000isommp42")), box("moov", box("trak", box("mdia", box("hdlr", track)))), box("mdat", Buffer.alloc(16))]);
}
const pdf = (body = "<< /Type /Catalog >>") => Buffer.from(`%PDF-1.7\n1 0 obj\n${body}\nendobj\n%%EOF\n`);
const validate = (data: Buffer, mimeType = "application/pdf", fileName = "brief.pdf") => validateMessageFile({ data, mimeType, fileName });
function multipart(type: string, name = "attachment", body: BlobPart = "test") {
  const form = new FormData(); form.set("file", new File([body], name, { type }));
  return new Request("http://localhost/upload", { method: "POST", body: form });
}

describe("message file validation and safe projection", () => {
  it("records bounded signature validation, bytes and checksum without claiming malware sanitization", () => {
    const bytes = pdf();
    expect(validate(bytes)).toMatchObject({ mimeType: "application/pdf", fileName: "brief.pdf", sizeBytes: bytes.length,
      checksum: createHash("sha256").update(bytes).digest("hex"), sanitizerVersion: MESSAGE_FILE_VALIDATION_VERSION, width: null, height: null });
    expect(MESSAGE_FILE_VALIDATION_VERSION).toContain("signature");
  });
  it.each(["/JavaScript", "/J#53", "/Java#53cript", "/OpenAction", "/AA", "/Launch", "/EmbeddedFile", "/RichMedia", "/XFA", "/Encrypt"])("rejects detected active PDF feature %s", (feature) => {
    expect(() => validate(pdf(`<< ${feature} (active) >>`))).toThrow("Active, embedded or encrypted PDF content is not supported");
  });
  it.each(["text/html", "image/svg+xml", "application/zip", "application/javascript", "__proto__", "constructor"])("does not accept unlisted MIME %s", (mimeType) => {
    expect(isMessageFileMime(mimeType)).toBe(false);
    expect(() => validate(Buffer.from("payload"), mimeType)).toThrow();
  });
  it("rejects empty, oversized, missing EOF and MIME-spoofed documents", () => {
    for (const data of [Buffer.alloc(0), Buffer.from("<html>bad</html>"), Buffer.from("%PDF-1.7\nNo EOF"), Buffer.alloc(MESSAGE_FILE_TYPES["application/pdf"].maxBytes + 1)]) {
      expect(() => validate(data)).toThrow();
    }
  });
  it.each([["video/mp4", "vide"], ["audio/mp4", "soun"]] as const)("accepts a bounded %s track and rejects the wrong media kind", (mimeType, handler) => {
    expect(validate(mp4(handler), mimeType)).toMatchObject({ mimeType, width: null, height: null });
    expect(() => validate(mp4(handler === "vide" ? "soun" : "vide"), mimeType)).toThrow();
  });
  it("rejects truncated, oversized and excessive MP4 box trees without scanning arbitrary nested payloads", () => {
    const ftyp = box("ftyp", Buffer.from("isom0000isommp42"));
    const forgedHandler = Buffer.alloc(12); forgedHandler.write("vide", 8);
    expect(() => validate(Buffer.concat([ftyp, box("hdlr", forgedHandler)]), "video/mp4")).toThrow();
    const truncated = mp4("vide").subarray(0, -1);
    expect(() => validate(truncated, "video/mp4")).toThrow();
    const hugeBox = Buffer.alloc(16); hugeBox.writeUInt32BE(1); hugeBox.write("moov", 4); hugeBox.writeBigUInt64BE(2n ** 60n, 8);
    expect(() => validate(Buffer.concat([ftyp, hugeBox]), "video/mp4")).toThrow();
    expect(() => validate(Buffer.concat([ftyp, ...Array.from({ length: 10_001 }, () => box("free")), mp4("vide")]), "video/mp4")).toThrow();
  });
  it("keeps filenames path-free, control-free, extension-fixed and valid UTF-8 after Unicode truncation", () => {
    expect(safeAttachmentName("../../evil.html\r\n.exe", "application/pdf")).toBe("evil.html.pdf");
    expect(safeAttachmentName("C:\\secret\\notes.exe", "audio/mp4")).toBe("notes.m4a");
    const value = safeAttachmentName(`A${"𐐀".repeat(100)}.pdf`, "application/pdf");
    expect(Array.from(value.replace(/\.pdf$/, ""))).toHaveLength(90);
    expect(() => encodeURIComponent(value)).not.toThrow();
    expect(() => privateFileHeaders("application/pdf", value, 100)).not.toThrow();
  });
  it("uses download-only private headers and never exposes storage inventory through file DTOs", () => {
    expect(privateFileHeaders("application/pdf", "a\"\r\nContent-Type: text/html.pdf", 50)).toMatchObject({
      "content-type": "application/pdf", "content-length": "50", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "cache-control": "private, no-store, max-age=0",
    });
    expect(privateFileHeaders("application/pdf", "brief.pdf", 50)["content-disposition"]).toMatch(/^attachment;/);
    const input = { id: "attachment", altText: "Brief", position: 0, storageObject: { id: "opaque", purpose: "MESSAGE_FILE", status: "ATTACHED", mimeType: "application/pdf", fileName: "brief.pdf", sanitizerVersion: MESSAGE_FILE_VALIDATION_VERSION, width: null, height: null, sizeBytes: 50, objectKey: "private/secret.pdf", checksum: "secret", provider: "local", ownerId: "owner" } };
    const projected = projectMessageAttachment(input);
    expect(projected).toEqual({ id: "opaque", altText: "Brief", position: 0, url: "/api/media/opaque", mimeType: "application/pdf", fileName: "brief.pdf", sizeBytes: 50, width: null, height: null });
    expect(JSON.stringify(projected)).not.toMatch(/objectKey|checksum|owner|provider|secret/);
    for (const override of [{ status: "STAGED" }, { sanitizerVersion: null }, { mimeType: "text/html" }, { width: 1 }]) {
      expect(projectMessageAttachment({ ...input, storageObject: { ...input.storageObject, ...override } })).toBeNull();
    }
  });
});

describe("bounded attachment multipart parsing", () => {
  it.each([["audio/x-wav", "audio/wav"], ["audio/x-m4a", "audio/mp4"], ["application/pdf", "application/pdf"]])("canonicalizes allowed %s without trusting extra metadata", async (supplied, canonical) => {
    expect(await parseSingleMessageUpload(multipart(supplied, "brief"))).toMatchObject({ mimeType: canonical, fileName: "brief" });
  });
  it("rejects duplicate parts, extra fields, empty files and unknown formats", async () => {
    const form = new FormData(); form.append("file", new File(["one"], "one.pdf", { type: "application/pdf" }));
    form.append("file", new File(["two"], "two.pdf", { type: "application/pdf" }));
    await expect(parseSingleMessageUpload(new Request("http://localhost/upload", { method: "POST", body: form }))).rejects.toMatchObject({ status: 400 });
    form.delete("file"); form.set("file", new File(["one"], "one.pdf", { type: "application/pdf" })); form.set("ownerId", "other");
    await expect(parseSingleMessageUpload(new Request("http://localhost/upload", { method: "POST", body: form }))).rejects.toMatchObject({ status: 400 });
    await expect(parseSingleMessageUpload(multipart("application/pdf", "empty.pdf", ""))).rejects.toMatchObject({ status: 413 });
    await expect(parseSingleMessageUpload(multipart("text/html"))).rejects.toMatchObject({ status: 415 });
  });
  it("enforces total request and type-specific limits before further processing", async () => {
    const oversized = multipart("video/mp4"); oversized.headers.set("content-length", String(MAX_MESSAGE_FILE_BYTES + 64 * 1024 + 1));
    await expect(parseSingleMessageUpload(oversized)).rejects.toMatchObject({ status: 413 });
    await expect(parseSingleMessageUpload(multipart("application/pdf", "large.pdf", new Uint8Array(MESSAGE_FILE_TYPES["application/pdf"].maxBytes + 1)))).rejects.toMatchObject({ status: 413 });
  });
});

describe("single private media byte ranges", () => {
  it.each([["bytes=0-4", { start: 0, end: 4 }], ["bytes=5-", { start: 5, end: 9 }], ["bytes=-3", { start: 7, end: 9 }], ["bytes=2-99", { start: 2, end: 9 }], ["bytes=-99", { start: 0, end: 9 }]] as const)("supports bounded %s", (value, expected) => {
    expect(mediaByteRange(value, 10)).toEqual(expected);
  });
  it.each(["bytes=10-", "bytes=7-2", "bytes=-0", "bytes=-", "bytes=0-1,2-3", "bytes=1.5-3", "bytes=9007199254740992-", "items=0-4"])("rejects malformed or unsatisfiable %s", (value) => {
    expect(mediaByteRange(value, 10)).toBe("invalid");
  });
  it("returns full media only when no range is requested", () => { expect(mediaByteRange(null, 10)).toBeNull(); });
});
