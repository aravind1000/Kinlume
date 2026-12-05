import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson, readRequestBody } from "@/lib/security/request";
import { messageReceiptSchema } from "@/lib/validation/message-receipts";
import { markConversationRead } from "@/server/services/messaging-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  const { id } = await context.params;
  // Next can expose an empty POST as a truthy ReadableStream. Inspect bounded
  // bytes rather than mistaking that stream for a JSON receipt payload.
  const bytes = await readRequestBody(request, 128 * 1024);
  const input = bytes.length ? await parseJson(new Request(request.url, {
    method: "POST", headers: request.headers, body: Uint8Array.from(bytes),
  }), messageReceiptSchema.partial()) : null;
  return ok(await markConversationRead(session.userId, id, input?.messageIds));
});
