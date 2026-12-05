import { randomUUID } from "node:crypto";
import { Prisma, type OpportunityType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { consumeUsageWithClient } from "./usage-service";
import { uniqueSlug } from "@/lib/text/slug";
import { upsertCatalogItem } from "./catalog-service";
import { publicActorWhere } from "./user-eligibility";
import type { UpdateOpportunityInput } from "@/lib/validation/opportunities";
import { appendEngagementEvent, createNotificationWithEvent } from "./engagement-outbox";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible } from "./moderation-projection-service";

type CreateOpportunityInput = {
  type: OpportunityType;
  title: string;
  description: string;
  skills: string[];
  budgetMin?: number;
  budgetMax?: number;
  currency?: string;
  deadline?: string;
  location?: string;
  remote: boolean;
  visibility: "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC";
  applicationLimit?: number;
};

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

async function opportunitySkillLinks(tx: Prisma.TransactionClient, names: string[]) {
  const distinct = new Map(names.map((name) => {
    const clean = sanitizePlainText(name, 120);
    return [clean.normalize("NFKC").toLocaleLowerCase("en-US"), clean];
  }));
  const skillIds = new Set<string>();
  // Catalog upserts share a transaction and may resolve to the same existing
  // skill. Deduplicate both labels and IDs before creating the relation rows.
  for (const name of distinct.values()) {
    const skill = await upsertCatalogItem(name, "skill", (slug, cleanName) => tx.skill.upsert({ where: { slug }, create: { slug, name: cleanName, category: "opportunity" }, update: {} }));
    skillIds.add(skill.id);
  }
  return [...skillIds].map((skillId) => ({ skillId }));
}

export async function listOpportunities(userId: string, options: { type?: OpportunityType; q?: string; remote?: boolean; limit: number; cursor?: string; view?: "all" | "mine" | "applied" | "saved" }) {
  const restrictions = await activeRestrictionSet(["OPPORTUNITY"]);
  const [opportunities, viewer] = await Promise.all([prisma.opportunity.findMany({
    where: {
      id: { notIn: [...restrictions.ids("OPPORTUNITY")] },
      ...(options.view === "mine" ? { creatorId: userId } : {
        visibility: "PUBLIC" as const,
        creator: publicActorWhere(userId),
        ...(options.view === "applied" ? { applications: { some: { userId } } } : options.view === "saved" ? { saves: { some: { userId } } } : {
          status: "OPEN" as const,
          // Applied (including withdrawn/rejected) is the application history.
          // Filter before the retrieval cap/ranking, not on an already paged UI.
          applications: { none: { userId } },
          AND: [{ OR: [{ deadline: null }, { deadline: { gt: new Date() } }] }],
        }),
      }),
      ...(options.type ? { type: options.type } : {}),
      ...(options.remote !== undefined ? { remote: options.remote } : {}),
      ...(options.q ? { OR: [{ title: { contains: options.q, mode: "insensitive" } }, { description: { contains: options.q, mode: "insensitive" } }, { skills: { some: { skill: { name: { contains: options.q, mode: "insensitive" } } } } }] } : {}),
    },
    include: {
      creator: { select: { id: true } },
      skills: { include: { skill: true } },
      _count: { select: { applications: true, saves: true } },
      applications: { where: { userId }, select: { id: true, status: true } },
      saves: { where: { userId }, select: { userId: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
  }), prisma.user.findUnique({ where: { id: userId }, select: { skills: { include: { skill: true } }, goals: { where: { status: "ACTIVE" }, include: { goal: true } }, preference: true } })]);
  const viewerSkills = new Set((viewer?.skills ?? []).map(({ skill }) => skill.name.toLowerCase()));
  const goalTokens = new Set((viewer?.goals ?? []).flatMap(({ goal }) => goal.name.toLowerCase().split(/\W+/).filter((token) => token.length >= 4)));
  const ranked = opportunities.map((opportunity) => {
    const matchedSkills = opportunity.skills.map(({ skill }) => skill.name).filter((name) => viewerSkills.has(name.toLowerCase()));
    const skillScore = opportunity.skills.length ? Math.round(matchedSkills.length / opportunity.skills.length * 60) : 20;
    const searchable = `${opportunity.title} ${opportunity.description}`.toLowerCase();
    const goalAligned = [...goalTokens].some((token) => searchable.includes(token));
    const remoteAligned = opportunity.remote && Boolean(viewer?.preference?.remoteOkay);
    const matchScore = Math.min(100, 20 + skillScore + (goalAligned ? 10 : 0) + (remoteAligned ? 10 : 0));
    const why = [
      ...matchedSkills.slice(0, 2).map((skill) => `Matches your ${skill} experience`),
      ...(goalAligned ? ["Aligns with one of your current goals"] : []),
      ...(remoteAligned ? ["Fits your remote-work preference"] : []),
    ];
    return { ...opportunity, matchScore, why: why.length ? why : ["Adds a potentially useful opportunity outside your usual network"] };
  }).sort((left, right) => right.matchScore - left.matchScore || right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
  const offset = options.cursor ? Math.max(0, ranked.findIndex(({ id }) => id === options.cursor) + 1) : 0;
  const page = ranked.slice(offset, offset + options.limit);
  return { opportunities: page, nextCursor: offset + options.limit < ranked.length ? page.at(-1)?.id ?? null : null };
}

export async function createOpportunity(userId: string, input: CreateOpportunityInput) {
  const owner = await prisma.user.findUnique({ where: { id: userId }, select: { planCode: true } });
  if (!owner) throw notFound("User");
  const id = randomUUID();
  const title = sanitizePlainText(input.title, 140);
  const description = sanitizePlainText(input.description, 8_000);
  const content = `${title}\n${description}`;
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: userId, surface: "OPPORTUNITY", content, sourceId: id }),
    subject: { type: "OPPORTUNITY", id }, evidence: { content },
    authorize: async (tx) => {
      const current = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { planCode: true } });
      if (!current) throw notFound("User");
    },
    publish: async (tx) => {
    await consumeUsageWithClient(tx, userId, owner.planCode, "OPPORTUNITY_FEATURE");
    const opportunity = await tx.opportunity.create({
      data: {
        id,
        creatorId: userId,
        type: input.type,
        title,
        slug: uniqueSlug(input.title, "opportunity"),
        description,
        budgetMin: input.budgetMin,
        budgetMax: input.budgetMax,
        currency: input.currency,
        deadline: input.deadline ? new Date(input.deadline) : undefined,
        location: input.location ? sanitizePlainText(input.location, 160) : undefined,
        remote: input.remote,
        visibility: input.visibility,
        applicationLimit: input.applicationLimit,
        skills: {
          create: await opportunitySkillLinks(tx, input.skills),
        },
      },
      include: { skills: { include: { skill: true } } },
    });
    await tx.analyticsEvent.create({ data: { userId, type: "OPPORTUNITY_CREATED", metadata: { opportunityId: opportunity.id, type: opportunity.type } } });
    await appendEngagementEvent(tx, {
      idempotencyKey: `opportunity.created:${opportunity.id}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "OPPORTUNITY_CREATED",
      sourceType: "OPPORTUNITY",
      sourceId: opportunity.id,
      payload: { opportunityId: opportunity.id },
    });
    return opportunity;
    },
  });
}

export async function applyToOpportunity(userId: string, opportunityId: string, message?: string) {
  const cleanMessage = message ? sanitizePlainText(message, 2_000) : undefined;
  const id = randomUUID();
  const publish = async (tx: Prisma.TransactionClient) => {
    const opportunity = await tx.opportunity.findFirst({ where: { id: opportunityId, creator: publicActorWhere(userId) }, include: { _count: { select: { applications: true } } } });
    if (!opportunity || opportunity.status !== "OPEN" || opportunity.visibility !== "PUBLIC") throw notFound("Opportunity");
    if (opportunity.creatorId === userId) throw badRequest("You cannot apply to your own opportunity");
    if (opportunity.deadline && opportunity.deadline <= new Date()) throw badRequest("This opportunity is past its deadline");
    if (await tx.opportunityApplication.findUnique({ where: { opportunityId_userId: { opportunityId, userId } } })) throw conflict("You have already applied");
    if (opportunity.applicationLimit && opportunity._count.applications >= opportunity.applicationLimit) throw badRequest("This opportunity is no longer accepting applications");
    const application = await tx.opportunityApplication.create({ data: { id, opportunityId, userId, message: cleanMessage } });
    await createNotificationWithEvent(tx, {
      idempotencyKey: `opportunity.application.created:${application.id}:${opportunity.creatorId}`,
      recipientId: opportunity.creatorId,
      actorId: userId,
      type: "OPPORTUNITY_APPLICATION_CREATED",
      sourceType: "OPPORTUNITY_APPLICATION",
      sourceId: application.id,
      payload: { opportunityId, applicationId: application.id },
      notification: {
        type: "OPPORTUNITY_MATCH",
        title: "New opportunity application",
        body: `Someone applied to ${opportunity.title}.`,
        actionUrl: `/opportunities/${opportunityId}`,
        metadata: { opportunityId, applicationId: application.id },
      },
    });
    await appendEngagementEvent(tx, {
      idempotencyKey: `opportunity.application.created:${application.id}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "OPPORTUNITY_APPLICATION_CREATED",
      sourceType: "OPPORTUNITY_APPLICATION",
      sourceId: application.id,
      payload: { opportunityId, applicationId: application.id },
    });
    await tx.analyticsEvent.create({ data: { userId, type: "OPPORTUNITY_APPLIED", metadata: { opportunityId, applicationId: application.id } } });
    return application;
  };
  if (!cleanMessage) return serializableTransaction(publish);
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: userId, surface: "OPPORTUNITY_APPLICATION", content: cleanMessage, sourceId: id }),
    subject: { type: "OPPORTUNITY_APPLICATION", id }, evidence: { content: cleanMessage },
    authorize: async (tx) => {
      const active = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } });
      if (!active) throw notFound("User");
    },
    publish,
  });
}

export async function saveOpportunity(userId: string, opportunityId: string) {
  await assertModeratedSubjectVisible("OPPORTUNITY", opportunityId);
  const exists = await prisma.opportunity.findFirst({ where: { id: opportunityId, status: "OPEN", visibility: "PUBLIC", creator: publicActorWhere(userId) }, select: { id: true } });
  if (!exists) throw notFound("Opportunity");
  return prisma.opportunitySave.upsert({ where: { opportunityId_userId: { opportunityId, userId } }, create: { opportunityId, userId }, update: {} });
}

export async function unsaveOpportunity(userId: string, opportunityId: string) {
  // A member may always remove their own saved reference, even after a listing
  // closes or becomes private. Do not expose or require access to the listing.
  await prisma.opportunitySave.deleteMany({ where: { opportunityId, userId } });
  return { saved: false };
}

export async function getOpportunity(userId: string, opportunityId: string) {
  await assertModeratedSubjectVisible("OPPORTUNITY", opportunityId);
  const restrictions = await activeRestrictionSet(["OPPORTUNITY_APPLICATION"]);
  const opportunity = await prisma.opportunity.findFirst({
    where: { id: opportunityId, OR: [{ creatorId: userId }, { visibility: "PUBLIC", creator: publicActorWhere(userId) }] },
    include: { creator: { select: { id: true } }, skills: { include: { skill: true } }, applications: { where: { userId, id: { notIn: [...restrictions.ids("OPPORTUNITY_APPLICATION")] } }, select: { id: true, status: true, message: true, appliedAt: true } }, saves: { where: { userId }, select: { userId: true } } },
  });
  if (!opportunity) throw notFound("Opportunity");
  return { ...opportunity, owner: opportunity.creatorId === userId };
}

export async function listOpportunityApplications(userId: string, opportunityId: string) {
  await assertModeratedSubjectVisible("OPPORTUNITY", opportunityId);
  const restrictions = await activeRestrictionSet(["OPPORTUNITY_APPLICATION"]);
  const opportunity = await prisma.opportunity.findFirst({ where: { id: opportunityId, creatorId: userId }, select: { id: true } });
  if (!opportunity) throw notFound("Opportunity");
  const applications = await prisma.opportunityApplication.findMany({
    where: { opportunityId, id: { notIn: [...restrictions.ids("OPPORTUNITY_APPLICATION")] }, user: publicActorWhere(userId) },
    include: { user: { select: { id: true, profile: { select: { firstName: true, lastName: true, headline: true } }, preference: { select: { defaultProfileVisibility: true } }, profilePrivacy: { where: { field: { in: ["name", "headline"] } } } } } },
    orderBy: [{ appliedAt: "desc" }, { id: "desc" }],
  });
  return applications.map(({ user, ...application }) => {
    const visible = (field: string) => (user.profilePrivacy.find((rule) => rule.field === field)?.visibility ?? user.preference?.defaultProfileVisibility ?? "MATCHING_ONLY") === "PUBLIC";
    return { ...application, user: { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName : null, lastName: visible("name") ? user.profile?.lastName : null, headline: visible("headline") ? user.profile?.headline : null } } };
  });
}

export async function updateOpportunityStatus(userId: string, opportunityId: string, status: "OPEN" | "PAUSED" | "CLOSED" | "FILLED" | "CANCELLED") {
  return updateOpportunity(userId, opportunityId, { status });
}

export async function updateOpportunity(userId: string, opportunityId: string, input: UpdateOpportunityInput) {
  const operationId = randomUUID();
  const preliminary = await prisma.opportunity.findFirst({ where: { id: opportunityId, creatorId: userId } });
  if (!preliminary) throw notFound("Opportunity");
  const title = input.title === undefined ? preliminary.title : sanitizePlainText(input.title, 140);
  const description = input.description === undefined ? preliminary.description : sanitizePlainText(input.description, 8_000);
  const publishesText = input.title !== undefined || input.description !== undefined;
  const publish = async (tx: Prisma.TransactionClient) => {
    const opportunity = await tx.opportunity.findFirst({ where: { id: opportunityId, creatorId: userId } });
    if (!opportunity) throw notFound("Opportunity");
    if (publishesText && (opportunity.title !== preliminary.title || opportunity.description !== preliminary.description)) {
      throw conflict("This opportunity changed while its content was being checked. Please retry.");
    }
    const budgetMin = input.budgetMin === undefined ? opportunity.budgetMin : input.budgetMin;
    const budgetMax = input.budgetMax === undefined ? opportunity.budgetMax : input.budgetMax;
    if (budgetMin !== null && budgetMax !== null && Number(budgetMax) < Number(budgetMin)) throw badRequest("Maximum budget must be greater than or equal to minimum budget");
    const { skills, deadline, location, ...fields } = input;
    await tx.opportunity.update({
      where: { id: opportunityId },
      data: {
        ...fields,
        title,
        description,
        ...(deadline !== undefined ? { deadline: deadline ? new Date(deadline) : null } : {}),
        ...(location !== undefined ? { location: location === null ? null : sanitizePlainText(location, 160) } : {}),
        ...(skills !== undefined ? { skills: { deleteMany: {}, create: await opportunitySkillLinks(tx, skills) } } : {}),
      },
    });
    await appendEngagementEvent(tx, {
      idempotencyKey: `opportunity.updated:${opportunityId}:${userId}:${operationId}`,
      recipientId: userId,
      actorId: userId,
      type: "OPPORTUNITY_UPDATED",
      sourceType: "OPPORTUNITY",
      sourceId: opportunityId,
      payload: { opportunityId },
    });
  };
  if (publishesText) {
    const content = `${title}\n${description}`;
    await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: () => evaluateContent({ actorId: userId, surface: "OPPORTUNITY", content, sourceId: opportunityId }),
      subject: { type: "OPPORTUNITY", id: opportunityId }, evidence: { content },
      authorize: async (tx) => {
        const current = await tx.opportunity.findFirst({ where: { id: opportunityId, creatorId: userId }, select: { id: true } });
        if (!current) throw notFound("Opportunity");
      },
      publish,
    });
  } else await serializableTransaction(publish);
  return getOpportunity(userId, opportunityId);
}

export async function reviewOpportunityApplication(userId: string, opportunityId: string, applicationId: string, status: "REVIEWING" | "SHORTLISTED" | "ACCEPTED" | "REJECTED" | "WITHDRAWN") {
  const operationId = randomUUID();
  return serializableTransaction(async (tx) => {
    const application = await tx.opportunityApplication.findFirst({ where: { id: applicationId, opportunityId, opportunity: { OR: [{ creatorId: userId }, { applications: { some: { userId, id: applicationId } } }] } }, include: { opportunity: { select: { creatorId: true, title: true } } } });
    if (!application) throw notFound("Application");
    const isOwner = application.opportunity.creatorId === userId;
    if (status === "WITHDRAWN" ? application.userId !== userId : !isOwner) throw forbidden("Only the applicant can withdraw; only the listing owner can review applications");
    if (application.status === status) return application;
    if (application.status === "WITHDRAWN") throw conflict("A withdrawn application cannot be reviewed");
    const updated = await tx.opportunityApplication.update({ where: { id: applicationId }, data: { status } });
    const recipientId = status === "WITHDRAWN" ? application.opportunity.creatorId : application.userId;
    await createNotificationWithEvent(tx, {
      idempotencyKey: `opportunity.application.${status.toLowerCase()}:${applicationId}:${recipientId}:${operationId}`,
      recipientId,
      actorId: userId,
      type: "OPPORTUNITY_APPLICATION_UPDATED",
      sourceType: "OPPORTUNITY_APPLICATION",
      sourceId: applicationId,
      payload: { opportunityId, applicationId, status },
      notification: {
        type: "OPPORTUNITY_MATCH",
        title: "Application updated",
        body: `An application for ${application.opportunity.title} is now ${status.toLowerCase()}.`,
        actionUrl: `/opportunities/${opportunityId}`,
        metadata: { opportunityId, applicationId, status },
      },
    });
    return updated;
  });
}
