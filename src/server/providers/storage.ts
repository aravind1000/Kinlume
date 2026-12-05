import { getEnv } from "@/lib/config/env";
import { ApiError } from "@/lib/http/errors";
import { measureOperation } from "@/lib/observability";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { signS3Request } from "./s3-signature";
import { isMessageFileMime, MESSAGE_FILE_TYPES } from "@/domain/message-attachments";

export type UploadInput = {
  data: Uint8Array;
  contentType: string;
  fileName: string;
  ownerId: string;
};

export interface StorageProvider {
  readonly name: string;
  upload(input: UploadInput): Promise<{ key: string; url: string }>;
  put(key: string, input: UploadInput): Promise<void>;
  remove(key: string): Promise<void>;
  read(key: string): Promise<{ data: Uint8Array; contentType: string } | null>;
}

const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
function objectSizeLimit(key: string): number {
  const mimeType = contentTypeFromKey(key);
  return isMessageFileMime(mimeType) ? MESSAGE_FILE_TYPES[mimeType].maxBytes : 8 * 1024 * 1024;
}

export function getLocalStorageRoot(baseDirectory = process.cwd()): string {
  return path.resolve(baseDirectory, ".nexus-data", "uploads");
}

function validateUpload(input: UploadInput): void {
  if (!allowedTypes.has(input.contentType) && !isMessageFileMime(input.contentType)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "This file type is not allowed");
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(input.ownerId) || input.data.byteLength === 0) {
    throw new ApiError(400, "BAD_REQUEST", "Upload must include a valid owner and non-empty file");
  }
  const limit = isMessageFileMime(input.contentType) ? MESSAGE_FILE_TYPES[input.contentType].maxBytes : 8 * 1024 * 1024;
  if (input.data.byteLength > limit) {
    throw new ApiError(413, "BAD_REQUEST", "File exceeds the allowed size limit");
  }
}

function validateKey(key: string): void {
  if (!/^[a-zA-Z0-9_-]+\/[a-f0-9-]+\.(?:jpe?g|png|webp|pdf|mp3|ogg|wav|m4a|mp4|webm)$/.test(key)) {
    throw new ApiError(400, "BAD_REQUEST", "Invalid storage key");
  }
}

function createKey(input: UploadInput): string {
  const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const extension = isMessageFileMime(input.contentType) ? MESSAGE_FILE_TYPES[input.contentType].extension : extensions[input.contentType];
  return `${input.ownerId}/${crypto.randomUUID()}.${extension}`;
}

class LocalStorageProvider implements StorageProvider {
  readonly name = "local";
  private readonly contentTypes = new Map<string, string>();

  private resolveKey(key: string): string {
    validateKey(key);
    const root = getLocalStorageRoot();
    const resolved = path.resolve(root, key);
    if (!resolved.startsWith(`${root}${path.sep}`)) throw new ApiError(400, "BAD_REQUEST", "Invalid storage key");
    return resolved;
  }

  async upload(input: UploadInput): Promise<{ key: string; url: string }> {
    validateUpload(input);
    const key = createKey(input);
    await this.put(key, input);
    return { key, url: `/api/uploads/${key}` };
  }

  async put(key: string, input: UploadInput): Promise<void> {
    return measureOperation("provider.storage", { provider: "local", action: "write" }, async () => {
      validateUpload(input);
      const target = this.resolveKey(key);
      await mkdir(path.dirname(target), { recursive: true });
      try {
        await writeFile(target, input.data, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
        const current = await readFile(target);
        if (!current.equals(Buffer.from(input.data))) {
          throw new ApiError(409, "CONFLICT", "The storage key is already in use");
        }
      }
      this.contentTypes.set(key, input.contentType);
    });
  }

  async remove(key: string): Promise<void> {
    return measureOperation("provider.storage", { provider: "local", action: "delete" }, async () => {
      try { await unlink(this.resolveKey(key)); } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      }
      this.contentTypes.delete(key);
    });
  }

  async read(key: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    return measureOperation("provider.storage", { provider: "local", action: "read" }, async () => {
      try {
        const target = this.resolveKey(key);
        const limit = objectSizeLimit(key);
        if ((await stat(target)).size > limit) throw new ApiError(502, "PROVIDER_ERROR", "Stored object exceeds the size limit");
        const data = await readFile(target);
        if (data.byteLength > limit) throw new ApiError(502, "PROVIDER_ERROR", "Stored object exceeds the size limit");
        return { data, contentType: this.contentTypes.get(key) ?? contentTypeFromKey(key) };
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      }
    });
  }
}

function contentTypeFromKey(key: string): string {
  for (const [mimeType, definition] of Object.entries(MESSAGE_FILE_TYPES)) if (key.endsWith(`.${definition.extension}`)) return mimeType;
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".webp")) return "image/webp";
  if (key.endsWith(".jpg") || key.endsWith(".jpeg")) return "image/jpeg";
  return "application/octet-stream";
}

export class S3CompatibleStorageProvider implements StorageProvider {
  readonly name = "s3";

  constructor(private readonly config: {
    endpoint: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
    region: string;
  }) {}

  private async request(method: "GET" | "PUT" | "DELETE", key: string, input?: UploadInput, conditional = false): Promise<Response> {
    validateKey(key);
    const endpoint = new URL(this.config.endpoint);
    // A path-style service endpoint supports AWS S3, R2, and MinIO without
    // ever exposing a public object URL or credentials to a browser.
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/${encodeURIComponent(this.config.bucket)}/${key}`;
    const headers = signS3Request({
      url: endpoint,
      method,
      accessKey: this.config.accessKey,
      secretKey: this.config.secretKey,
      region: this.config.region,
      data: input?.data,
      headers: input ? {
        "content-type": input.contentType,
        "cache-control": "private, no-store",
        ...(conditional ? { "if-none-match": "*" } : {}),
      } : undefined,
    });
    return fetch(endpoint, {
      method,
      headers,
      body: input ? new Uint8Array(input.data).buffer as ArrayBuffer : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  }

  private async expectSuccess(response: Response): Promise<void> {
    if (response.ok) return;
    await response.body?.cancel();
    throw new ApiError(502, "PROVIDER_ERROR", "Object storage could not complete the request");
  }

  async upload(input: UploadInput): Promise<{ key: string; url: string }> {
    validateUpload(input);
    const key = createKey(input);
    await this.put(key, input);
    return { key, url: `/api/uploads/${key}` };
  }

  async put(key: string, input: UploadInput): Promise<void> {
    try {
      return await measureOperation("provider.storage", { provider: "s3", action: "write" }, async () => {
        validateUpload(input);
        const response = await this.request("PUT", key, input, true);
        if (response.status === 412) {
          await response.body?.cancel();
          const current = await this.read(key);
          if (current && Buffer.from(current.data).equals(Buffer.from(input.data))) return;
          throw new ApiError(409, "CONFLICT", "The storage key is already in use");
        }
        await this.expectSuccess(response);
        await response.body?.cancel();
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "PROVIDER_ERROR", "Object storage is temporarily unavailable");
    }
  }

  async remove(key: string): Promise<void> {
    try {
      return await measureOperation("provider.storage", { provider: "s3", action: "delete" }, async () => {
        const response = await this.request("DELETE", key);
        if (response.status !== 404) await this.expectSuccess(response);
        await response.body?.cancel();
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "PROVIDER_ERROR", "Object storage is temporarily unavailable");
    }
  }

  async read(key: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    try {
      return await measureOperation("provider.storage", { provider: "s3", action: "read" }, async () => {
        const response = await this.request("GET", key);
        if (response.status === 404) {
          await response.body?.cancel();
          return null;
        }
        await this.expectSuccess(response);
        const reader = response.body?.getReader();
        if (!reader) throw new ApiError(502, "PROVIDER_ERROR", "Object storage returned an empty response");
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > objectSizeLimit(key)) {
              await reader.cancel();
              throw new ApiError(502, "PROVIDER_ERROR", "Stored object exceeds the size limit");
            }
            chunks.push(value);
          }
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(502, "PROVIDER_ERROR", "Stored object could not be read");
        } finally {
          reader.releaseLock();
        }
        return { data: Buffer.concat(chunks, size), contentType: contentTypeFromKey(key) };
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "PROVIDER_ERROR", "Object storage is temporarily unavailable");
    }
  }
}

let localProvider: LocalStorageProvider | undefined;

export function getStorageProvider(providerName?: string): StorageProvider {
  const env = getEnv();
  const selected = providerName ?? env.STORAGE_PROVIDER;
  if (selected === "s3") {
    if (!env.STORAGE_ENDPOINT || !env.STORAGE_BUCKET || !env.STORAGE_ACCESS_KEY || !env.STORAGE_SECRET_KEY) {
      throw new ApiError(503, "PROVIDER_ERROR", "Object storage is not configured");
    }
    return new S3CompatibleStorageProvider({ endpoint: env.STORAGE_ENDPOINT, bucket: env.STORAGE_BUCKET, accessKey: env.STORAGE_ACCESS_KEY, secretKey: env.STORAGE_SECRET_KEY, region: env.STORAGE_REGION });
  }
  if (selected !== "local") throw new ApiError(503, "PROVIDER_ERROR", "The stored object's provider is unavailable");
  localProvider ??= new LocalStorageProvider();
  return localProvider;
}
