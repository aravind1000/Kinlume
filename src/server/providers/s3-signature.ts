import { createHash, createHmac } from "node:crypto";

type SignatureInput = {
  url: URL;
  method: "GET" | "PUT" | "DELETE";
  accessKey: string;
  secretKey: string;
  region: string;
  data?: Uint8Array;
  headers?: Readonly<Record<string, string>>;
  now?: Date;
};

function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key: string | Uint8Array, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

/** Header-based AWS Signature V4; object bytes and all supplied headers are signed. */
export function signS3Request(input: SignatureInput): Headers {
  const timestamp = (input.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = timestamp.slice(0, 8);
  const payloadHash = sha256(input.data ?? "");
  const headers = new Headers(input.headers);
  headers.set("host", input.url.host);
  headers.set("x-amz-date", timestamp);
  headers.set("x-amz-content-sha256", payloadHash);
  headers.delete("authorization");
  const headerEntries = [...headers.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const signedHeaders = headerEntries.map(([name]) => name).join(";");
  const canonicalHeaders = headerEntries.map(([name, value]) => `${name}:${value.trim().replace(/\s+/g, " ")}\n`).join("");
  const canonicalPath = input.url.pathname.split("/").map((segment) => encode(decodeURIComponent(segment))).join("/");
  const canonicalQuery = [...input.url.searchParams.entries()]
    .map(([key, value]) => `${encode(key)}=${encode(value)}`).sort().join("&");
  const canonicalRequest = [input.method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", timestamp, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.secretKey}`, date), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  headers.set("authorization", `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`);
  return headers;
}
