import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { enforceSameOrigin } from "@/lib/security/request";
import { enforceRateLimit, rateLimitKey } from "@/lib/security/rate-limit";
import { summarizeCircle } from "@/ai/services/nexus-ai";
import { getCircle, listCirclePosts } from "@/server/services/community-service";
import { consumeUsage } from "@/server/services/usage-service";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";

export const POST = apiRoute<{ id: string }>(async (request, context) => {
  enforceSameOrigin(request);
  const session = await requireSession(request);
  await enforceRateLimit({ limit: 10, windowMs: 60 * 60_000, key: rateLimitKey(request, "circle-summary", session.userId) });
  const { id } = await context.params;
  const [circle, posts, user] = await Promise.all([
    getCircle(session.userId, id),
    listCirclePosts(session.userId, id, 100),
    prisma.user.findUnique({ where: { id: session.userId }, select: { planCode: true } }),
  ]);
  if (!user) throw notFound("User");
  const expertIds = new Set((await prisma.expertProfile.findMany({
    where: { enabled: true, userId: { in: circle.members.map(({ userId }) => userId) } },
    select: { userId: true },
  })).map(({ userId }) => userId));
  const groundedExperts = circle.members.flatMap(({ user: member }) => {
    if (!expertIds.has(member.id)) return [];
    const name = [member.profile?.firstName, member.profile?.lastName].filter(Boolean).join(" ");
    return name ? [name] : [];
  });
  const usage = await consumeUsage(session.userId, user.planCode, "AI_QUERY");
  const input = posts.map((post) => ({ title: post.title, body: post.sanitizedBody, comments: post._count.comments }));
  return ok({ summary: await summarizeCircle(input, groundedExperts, session.userId), usage });
});
