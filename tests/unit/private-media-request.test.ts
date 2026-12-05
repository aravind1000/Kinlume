import { describe, expect, it } from "vitest";
import { parseSingleImageUpload } from "@/server/services/private-media-request";

function multipart(entries: Array<[string, File | string]>): Request {
  const form = new FormData();
  for (const [key, value] of entries) form.append(key, value);
  return new Request("http://localhost/upload", { method: "POST", body: form });
}

describe("bounded private image multipart parsing", () => {
  it("accepts exactly one JPEG, PNG, or WebP file and returns only bounded bytes", async () => {
    const request = multipart([["file", new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" })]]);
    await expect(parseSingleImageUpload(request)).resolves.toEqual({ data: new Uint8Array([1, 2, 3]), mimeType: "image/png" });
  });

  it("rejects duplicate file parts and unexpected metadata", async () => {
    await expect(parseSingleImageUpload(multipart([
      ["file", new File(["a"], "one.png", { type: "image/png" })],
      ["file", new File(["b"], "two.png", { type: "image/png" })],
    ]))).rejects.toMatchObject({ status: 400 });
    await expect(parseSingleImageUpload(multipart([
      ["file", new File(["a"], "one.png", { type: "image/png" })],
      ["caption", "secret metadata"],
    ]))).rejects.toMatchObject({ status: 400 });
  });

  it("rejects arbitrary files, missing files, and oversize content-length before parsing", async () => {
    await expect(parseSingleImageUpload(multipart([["file", new File(["pdf"], "resume.pdf", { type: "application/pdf" })]]))).rejects.toMatchObject({ status: 415 });
    await expect(parseSingleImageUpload(multipart([]))).rejects.toMatchObject({ status: 400 });
    const request = multipart([["file", new File(["x"], "photo.webp", { type: "image/webp" })]]);
    request.headers.set("content-length", String(9 * 1024 * 1024));
    await expect(parseSingleImageUpload(request)).rejects.toMatchObject({ status: 413 });
  });
});
