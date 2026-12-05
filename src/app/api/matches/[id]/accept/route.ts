import { apiRoute } from "@/lib/http/route";
import { created } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { matchActionSchema } from "@/lib/validation/connections";
import { createConnectionRequest } from "@/server/services/connection-service";
import { prisma } from "@/lib/db/prisma";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { viewMatch } from "@/server/services/matching-service";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 20, windowMs: 24 * 60 * 60_000, key: rateLimitKey(request, "connection-fanout", session.userId) });
  const { id } = await context.params;
  const input = await parseJson(request, matchActionSchema);
  const match = await viewMatch(session.userId, id);
  const connectionRequest = await createConnectionRequest(session.userId, { receiverId: match.candidateId, ...input });
  // A request is not mutual acceptance. The connection service marks the match
  // ACCEPTED only after the recipient explicitly accepts it.
  await prisma.analyticsEvent.create({ data: { userId: session.userId, type: "MATCH_ACCEPTED", metadata: { matchId: id, connectionRequestId: connectionRequest.id, stage: "REQUEST_SENT" } } });
  return created({ request: connectionRequest });
});
