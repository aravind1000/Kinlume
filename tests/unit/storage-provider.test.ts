import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { S3CompatibleStorageProvider } from "@/server/providers/storage";
import { signS3Request } from "@/server/providers/s3-signature";

const exampleCredentials = {
  accessKey: "AKIAIOSFODNN7EXAMPLE",
  secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
};
const now = new Date("2013-05-24T00:00:00Z");

describe("S3 Signature V4 published AWS test vectors", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html
  it("matches the AWS GET Object reference signature", () => {
    const headers = signS3Request({ ...exampleCredentials, now, method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" } });
    expect(headers.get("authorization")).toBe("AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  it("matches the AWS PUT reference, including encoded object path and payload", () => {
    const headers = signS3Request({ ...exampleCredentials, now, method: "PUT", url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"), data: new TextEncoder().encode("Welcome to Amazon S3."), headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" } });
    expect(headers.get("authorization")).toContain("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("matches the AWS list signature after sorting query parameters", () => {
    const headers = signS3Request({ ...exampleCredentials, now, method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2") });
    expect(headers.get("authorization")).toContain("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

describe("S3 object operations", () => {
  const key = "owner-id/11111111-1111-4111-8111-111111111111.png";
  const provider = new S3CompatibleStorageProvider({ ...exampleCredentials, endpoint: "https://objects.example", bucket: "private-avatars" });
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => { vi.stubGlobal("fetch", fetchMock); fetchMock.mockReset(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("uploads bytes with signed authorization and returns only an authorized application URL", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const result = await provider.upload({ data: new Uint8Array([1, 2, 3]), contentType: "image/png", fileName: "../../photo.png", ownerId: "owner-id" });
    expect(result.key).toMatch(/^owner-id\/[a-f0-9-]+\.png$/);
    expect(result.url).toBe(`/api/uploads/${result.key}`);
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`https://objects.example/private-avatars/${result.key}`);
    expect(request).toMatchObject({ method: "PUT", redirect: "error", cache: "no-store" });
    const headers = new Headers(request?.headers);
    expect(headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(request?.body as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("conditionally puts a caller-selected opaque WebP key without returning a public URL", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const opaqueKey = "private/22222222-2222-4222-8222-222222222222.webp";
    await expect(provider.put(opaqueKey, { data: new Uint8Array([1, 2, 3]), contentType: "image/webp", fileName: "shared-image.webp", ownerId: "owner-id" })).resolves.toBeUndefined();
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`https://objects.example/private-avatars/${opaqueKey}`);
    expect(new Headers(request?.headers).get("if-none-match")).toBe("*");
  });

  it("rejects executable files before contacting storage", async () => {
    await expect(provider.upload({ data: new Uint8Array([1]), contentType: "application/x-msdownload", fileName: "program.exe", ownerId: "owner-id" })).rejects.toMatchObject({ status: 415 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores allowed message documents at a private opaque key", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    const result = await provider.upload({ data: new TextEncoder().encode("%PDF-1.7\n%%EOF\n"), contentType: "application/pdf", fileName: "brief.pdf", ownerId: "owner-id" });
    expect(result.key).toMatch(/^owner-id\/[a-f0-9-]+\.pdf$/);
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get("cache-control")).toBe("private, no-store");
  });

  it("downloads private object bytes", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    expect(await provider.read(key)).toEqual({ data: Buffer.from([1, 2, 3]), contentType: "image/png" });
    expect(fetchMock.mock.calls[0]![1]?.method).toBe("GET");
  });

  it("treats missing objects as absent and deletion as idempotent", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 404 }));
    expect(await provider.read(key)).toBeNull();
    await expect(provider.remove(key)).resolves.toBeUndefined();
  });

  it("does not mistake forbidden access for a missing object", async () => {
    fetchMock.mockResolvedValue(new Response("private provider details", { status: 403 }));
    await expect(provider.read(key)).rejects.toMatchObject({ status: 502, code: "PROVIDER_ERROR", message: "Object storage could not complete the request" });
  });

  it("returns a safe error for unavailable endpoints", async () => {
    fetchMock.mockRejectedValue(new Error("secret transport details"));
    await expect(provider.remove(key)).rejects.toMatchObject({ status: 503, message: "Object storage is temporarily unavailable" });
  });

  it("rejects traversal and invalid owners before contacting storage", async () => {
    await expect(provider.read("../secret.png")).rejects.toMatchObject({ status: 400 });
    await expect(provider.upload({ data: new Uint8Array([1]), contentType: "image/png", fileName: "photo.png", ownerId: "../owner" })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps streamed object size even when content-length is absent", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array(8 * 1024 * 1024 + 1)));
    await expect(provider.read(key)).rejects.toMatchObject({ status: 502, message: "Stored object exceeds the size limit" });
  });
});
