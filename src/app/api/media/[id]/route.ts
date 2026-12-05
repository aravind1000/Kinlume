import { apiRoute } from "@/lib/http/route";
import { getSession } from "@/lib/auth/session";
import { readPrivateMedia } from "@/server/services/private-media-service";
import { mediaByteRange } from "@/lib/http/media-range";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiRoute<{ id: string }>(async (request, context) => {
  const session = await getSession(request);
  await enforceRateLimit({ limit: 240, windowMs: 60_000, key: rateLimitKey(request, "media-read", session?.userId) });
  const { id } = await context.params;
  const media = await readPrivateMedia(session?.userId, id);
  const range = mediaByteRange(request.headers.get("range"), media.bytes.byteLength);
  if (range === "invalid") return new Response(null, { status: 416, headers: { ...media.headers, "content-range": `bytes */${media.bytes.byteLength}`, "content-length": "0" } });
  if (range) return new Response(new Uint8Array(media.bytes.slice(range.start, range.end + 1)).buffer as ArrayBuffer, {
    status: 206, headers: { ...media.headers, "accept-ranges": "bytes", "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${media.bytes.byteLength}` },
  });
  return new Response(new Uint8Array(media.bytes).buffer as ArrayBuffer, { status: 200, headers: media.headers });
});
