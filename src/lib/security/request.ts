import { z } from "zod";
import { badRequest, ApiError } from "@/lib/http/errors";
import { getEnv } from "@/lib/config/env";

const MAX_JSON_BODY_BYTES = 1024 * 1024;

export async function readRequestBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const contentLengthValue = request.headers.get("content-length");
  if (contentLengthValue !== null) {
    const contentLength = Number(contentLengthValue);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      throw badRequest("Content-Length must be a non-negative integer");
    }
    if (contentLength > maxBytes) {
      throw new ApiError(413, "BAD_REQUEST", "Request body exceeds the size limit");
    }
  }

  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, "BAD_REQUEST", "Request body exceeds the size limit");
      }
      chunks.push(value);
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw badRequest("Request body could not be read");
  } finally {
    reader.releaseLock();
  }
}

async function readBoundedJsonBody(request: Request): Promise<unknown> {
  try {
    const bytes = await readRequestBody(request, MAX_JSON_BODY_BYTES);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error;
    throw badRequest("Request body must contain valid JSON");
  }
}

export async function parseJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json" && !contentType.endsWith("+json")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  }

  const body = await readBoundedJsonBody(request);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(422, "VALIDATION_ERROR", "Request validation failed", parsed.error.flatten());
  }
  return parsed.data as z.output<S>;
}

export function enforceSameOrigin(request: Request): void {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
  const source = request.headers.get("origin") ?? request.headers.get("referer");
  let sourceOrigin: string | null = null;
  try {
    sourceOrigin = source ? new URL(source).origin : null;
  } catch {
    sourceOrigin = null;
  }

  const allowed = new Set([
    new URL(getEnv().NEXTAUTH_URL).origin,
    new URL(getEnv().NEXT_PUBLIC_APP_URL).origin,
  ]);
  if (!sourceOrigin || !allowed.has(sourceOrigin)) {
    throw new ApiError(403, "FORBIDDEN", "Request origin is not allowed");
  }
}

export function boundedInt(
  value: string | null,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}
