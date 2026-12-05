import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin, parseJson } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { opportunityExtractSchema } from "@/lib/validation/opportunities";
import { extractOpportunity } from "@/ai/services/nexus-ai";
import { notFound } from "@/lib/http/errors";
import { consumeUsageWithClient } from "@/server/services/usage-service";
import { prisma } from "@/lib/db/prisma";
import { evaluateContent } from "@/server/services/moderation-policy";
import { executeModeratedMutation } from "@/server/services/moderated-mutation-service";

async function serializableTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable transaction retry exhausted");
}

export const POST = apiRoute(async (request) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "opportunity-extract", session.userId) });
  const { text } = await parseJson(request, opportunityExtractSchema);
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { planCode: true } });
  if (!user) throw notFound("User");
  const subjectId = `opportunity-draft:${randomUUID()}`;
  const evaluation = await evaluateContent({ actorId: session.userId, surface: "OPPORTUNITY_EXTRACTION", content: text, sourceId: subjectId });
  if (evaluation.decision === "HOLD") {
    await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: async () => evaluation,
      subject: { type: "OPPORTUNITY", id: subjectId },
      authorize: async (tx) => {
        const active = await tx.user.findFirst({ where: { id: session.userId, status: "ACTIVE" }, select: { id: true } });
        if (!active) throw notFound("User");
      },
      publish: async () => undefined,
      evidence: { content: text, context: "opportunity extraction draft" },
    });
  }
  const extraction = await extractOpportunity(text, session.userId);
  const usage = await executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: async () => evaluation,
    subject: { type: "OPPORTUNITY", id: subjectId },
    authorize: async (tx) => {
      const active = await tx.user.findFirst({ where: { id: session.userId, status: "ACTIVE" }, select: { id: true, planCode: true } });
      if (!active) throw notFound("User");
    },
    publish: (tx) => consumeUsageWithClient(tx, session.userId, user.planCode, "AI_QUERY"),
    evidence: { content: text, context: "opportunity extraction draft" },
  });
  return ok({ extraction, usage });
});
