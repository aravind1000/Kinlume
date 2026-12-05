import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { requireSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { publicActorWhere } from "@/server/services/user-eligibility";

export const GET = apiRoute(async (request) => {
  const session = await requireSession(request);
  const invitations = await prisma.circleMember.findMany({ where: { userId: session.userId, status: "PENDING", circle: { creator: publicActorWhere(session.userId) } }, select: { id: true, circleId: true, invitedAt: true, circle: { select: { id: true, name: true, rules: true } } }, orderBy: { joinedAt: "desc" }, take: 50 });
  return ok({ invitations });
});
