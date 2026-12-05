import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { assignTeamRoles, TEAM_ASSIGNMENT_VERSION } from "@/domain/team-assignment";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { visibilitySchema } from "@/lib/validation/profile";
import { compileTeam } from "./agent-service";
import { summarizeConversation } from "@/ai/services/nexus-ai";
import { appendEngagementEvent, createNotificationWithEvent, createNotificationsWithEvents } from "./engagement-outbox";
import { evaluateContent, type ModerationEvaluation } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, moderationExcludedUserIds, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";

type CollaborationIdentity = {
  id: string;
  profile: { id?: string; firstName: string; lastName: string; avatarUrl: string | null; avatarStorageObjectId?: string | null } | null;
  preference: { defaultProfileVisibility: string } | null;
  profilePrivacy: Array<{ field: string; visibility: string }>;
};

function projectCollaborationIdentity(rawUser: CollaborationIdentity, viewerId: string, restrictions: ActiveRestrictionSet) {
  const user = projectModeratedIdentity(rawUser, restrictions);
  const privacy = new Map(user.profilePrivacy.map(({ field, visibility }) => [field, visibility]));
  const visible = (field: string) => user.id === viewerId || (privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC") === "PUBLIC";
  return { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName ?? null : null, lastName: visible("name") ? user.profile?.lastName ?? null : null, avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl ?? null : null } };
}
import { discoverableUserWhere, publicActorWhere } from "./user-eligibility";

async function serializableTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // Row locks use raw SQL, for which Prisma wraps PostgreSQL transaction
      // aborts in P2010 instead of its usual P2034 write-conflict code.
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && (
        error.code === "P2034" || (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code)))
      );
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable transaction retry exhausted");
}

export async function listConstellations(userId: string) {
  const restrictions = await activeRestrictionSet(["CONSTELLATION", "CONSTELLATION_MESSAGE", "CONSTELLATION_TASK", "CONSTELLATION_NOTES", ...identityModerationSubjects]);
  const constellations = await prisma.constellation.findMany({
    where: { id: { notIn: [...restrictions.ids("CONSTELLATION")] }, OR: [{ creatorId: userId }, { creator: publicActorWhere(userId), members: { some: { userId, status: { in: ["INVITED", "ACCEPTED"] } } } }] },
    include: { creator: { select: { id: true, profile: true, preference: true, profilePrivacy: true } }, members: { include: { user: { select: { id: true, profile: true, preference: true, profilePrivacy: true } } } }, tasks: { where: { id: { notIn: [...restrictions.ids("CONSTELLATION_TASK")] } } }, _count: { select: { messages: { where: { id: { notIn: [...restrictions.ids("CONSTELLATION_MESSAGE")] } } } } } },
    orderBy: { updatedAt: "desc" },
  });
  return constellations.map((constellation) => {
    const projectUser = (rawUser: typeof constellation.creator) => {
      const user = projectModeratedIdentity(rawUser, restrictions);
      const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
      const visible = (field: string) => user.id === userId || (privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC") === "PUBLIC";
      return { id: user.id, profile: { firstName: visible("name") ? user.profile?.firstName : null, lastName: visible("name") ? user.profile?.lastName : null, headline: visible("headline") ? user.profile?.headline : null, avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl : null } };
    };
    const viewerMembership = constellation.members.find((member) => member.userId === userId);
    const collaborator = constellation.creatorId === userId || viewerMembership?.status === "ACCEPTED";
    const visibleMembers = constellation.creatorId === userId
      ? constellation.members
      : collaborator
        ? constellation.members.filter(({ status }) => status === "INVITED" || status === "ACCEPTED")
        : constellation.members.filter(({ userId: memberId, status }) => memberId === userId || status === "ACCEPTED");
    return {
      ...constellation,
      sharedNotes: collaborator && !restrictions.has("CONSTELLATION_NOTES", constellation.id) ? constellation.sharedNotes : null,
      tasks: collaborator ? constellation.tasks : [],
      _count: { ...constellation._count, messages: collaborator ? constellation._count.messages : 0 },
      creator: projectUser(constellation.creator),
      members: visibleMembers.map((member) => ({ ...member, user: projectUser(member.user) })),
    };
  });
}

const teamProposalSchema = z.object({
  objective: z.string().max(2_000),
  algorithmVersion: z.literal(TEAM_ASSIGNMENT_VERSION),
  expiresAt: z.string().datetime(),
  candidates: z.array(z.object({
    role: z.string().max(100),
    rationale: z.string().max(240),
    requiredSkills: z.array(z.string().max(80)).max(8),
    candidate: z.object({ id: z.string().min(1) }).nullable(),
  })).max(8),
  gaps: z.array(z.string().max(2_000)).max(32),
  proposalGaps: z.array(z.string().max(2_000)).max(32).optional(),
  savedConstellationId: z.string().min(1).optional(),
  savedGaps: z.array(z.string().max(2_000)).max(40).optional(),
  savedSelection: z.object({ candidateIds: z.array(z.string()).max(8), visibility: visibilitySchema }).optional(),
});

const createdConstellationInclude = Prisma.validator<Prisma.ConstellationInclude>()({
  members: { include: { user: { select: { id: true } } } }, conversation: true,
});

export async function createConstellation(userId: string, objective: string, visibility: "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC", candidateIds?: string[], proposalId?: string) {
  const cleanObjective = sanitizePlainText(objective, 2_000);
  const evaluation: ModerationEvaluation = await evaluateContent({ actorId: userId, surface: "CONSTELLATION_OBJECTIVE", content: cleanObjective });
  // Older callers may compile and create in one request. The browser passes its
  // proposal ID so saving never reruns AI, reranks people, or charges twice.
  const compiled = proposalId ? null : await compileTeam(userId, objective);
  const resolvedProposalId = proposalId ?? compiled!.proposalId;
  await assertModeratedSubjectVisible("CONSTELLATION", resolvedProposalId);
  const requestedObjective = compiled?.objective ?? objective;
  const proposalSnapshot = await prisma.auditLog.findFirst({ where: { id: resolvedProposalId, actorId: userId, action: "TEAM_PROPOSAL_CREATED", entityType: "TeamProposal" }, select: { metadata: true } });
  const parsedSnapshot = teamProposalSchema.safeParse(proposalSnapshot?.metadata);
  if (!parsedSnapshot.success) throw notFound("Team proposal");
  const constellationId = parsedSnapshot.data.savedConstellationId
    ?? `constellation_${createHash("sha256").update(resolvedProposalId).digest("hex")}`;
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: async () => evaluation,
    subject: { type: "CONSTELLATION", id: constellationId },
    evidence: { content: cleanObjective },
    authorize: async (tx) => {
      if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("User");
    },
    publish: async (tx) => {
    await assertModeratedSubjectVisible("CONSTELLATION", resolvedProposalId, tx);
    await assertModeratedSubjectVisible("CONSTELLATION", constellationId, tx);
    const rows = await tx.$queryRaw<Array<{ metadata: Prisma.JsonValue }>>`
      SELECT "metadata" FROM "AuditLog"
      WHERE "id" = ${resolvedProposalId} AND "actorId" = ${userId}
        AND "action" = 'TEAM_PROPOSAL_CREATED' AND "entityType" = 'TeamProposal'
      FOR UPDATE
    `;
    const parsed = teamProposalSchema.safeParse(rows[0]?.metadata);
    if (!parsed.success) throw notFound("Team proposal");
    const proposal = parsed.data;
    if (proposal.objective !== requestedObjective) throw conflict("This proposal belongs to a different objective. Compile the updated objective first.");
    const proposedIds = proposal.candidates.flatMap(({ candidate }) => candidate ? [candidate.id] : []);
    const selectedIds = [...new Set(candidateIds ?? proposedIds)].sort();
    if (selectedIds.some((id) => id === userId || !proposedIds.includes(id))) {
      throw badRequest("Selected candidates must belong to this proposal. Compile a new proposal to change the team.");
    }
    const selection = { candidateIds: selectedIds, visibility };
    if (proposal.savedConstellationId) {
      if (!proposal.savedSelection || JSON.stringify(proposal.savedSelection) !== JSON.stringify(selection)) {
        throw conflict("This proposal was already saved with a different selection or visibility.");
      }
      const existing = await tx.constellation.findFirst({ where: { id: proposal.savedConstellationId, creatorId: userId }, include: createdConstellationInclude });
      if (!existing) throw conflict("This proposal was already used, but its constellation is no longer available.");
      return { constellation: existing, gaps: proposal.savedGaps ?? proposal.gaps };
    }
    if (Date.parse(proposal.expiresAt) <= Date.now()) throw conflict("This team proposal has expired. Compile again to refresh its candidates.");
    const viewer = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, select: { id: true } });
    if (!viewer) throw notFound("User");
    const excludedCandidates = await moderationExcludedUserIds(tx);
    const currentCandidates = selectedIds.length ? await tx.user.findMany({
      where: {
        ...discoverableUserWhere(userId), id: { in: selectedIds, not: userId, notIn: [...excludedCandidates] },
        preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } },
        submittedReports: { none: { reportedUserId: userId, status: { in: ["OPEN", "REVIEWING"] }, reason: { in: ["HARASSMENT", "SCAM", "UNSAFE_BEHAVIOR", "IMPERSONATION"] } } },
      },
      select: { id: true, skills: { where: { visibility: "PUBLIC" }, select: { skill: { select: { name: true } } } } },
    }) : [];
    const currentById = new Map(currentCandidates.map((candidate) => [candidate.id, candidate]));
    const members: Array<{ id: string; role: string; compatibility: number; reason: string }> = [];
    const gaps = [...(proposal.proposalGaps ?? proposal.gaps.filter((gap) => !/^(No strong grounded candidate found for|Confirm remaining requirements for|Clarify required skills for) /.test(gap)))];
    for (const role of proposal.candidates) {
      if (!role.candidate) { gaps.push(`No grounded candidate selected for ${role.role}.`); continue; }
      if (!selectedIds.includes(role.candidate.id)) { gaps.push(`No candidate selected for ${role.role}.`); continue; }
      const current = currentById.get(role.candidate.id);
      if (!current || members.some(({ id }) => id === current.id)) { gaps.push(`The proposed candidate for ${role.role} is no longer available. Recompile to refresh this role.`); continue; }
      const evidence = assignTeamRoles([role], [{ id: current.id, compatibility: 0, skills: current.skills.map(({ skill }) => skill.name) }])[0]!;
      if (evidence.roleFit === null) { gaps.push(`The proposed candidate for ${role.role} no longer has enough public skill evidence. Recompile to refresh this role.`); continue; }
      if (evidence.missingSkills.length) gaps.push(`Confirm remaining requirements for ${role.role}: ${evidence.missingSkills.join(", ")}.`);
      members.push({
        id: current.id, role: sanitizePlainText(role.role, 100), compatibility: evidence.roleFit,
        // Do not copy historical names, headlines, skill labels, or match text
        // into persistent selections after those profile fields change privacy.
        reason: `Publicly declared skills cover ${evidence.roleFit}% of this role's requirements. ${evidence.missingSkills.length ? `${evidence.missingSkills.length} requirements still need confirmation.` : "Confirm availability and interest together."}`,
      });
    }
    const uniqueGaps = [...new Set(gaps)];
    // Overall coverage includes open roles; a one-person, eight-role team must
    // not appear complete merely because that one role is a perfect fit.
    const compatibility = proposal.candidates.length ? Math.round(members.reduce((sum, member) => sum + member.compatibility, 0) / proposal.candidates.length) : 0;
    const constellation = await tx.constellation.create({
      data: {
        id: constellationId,
        creatorId: userId,
        objective: sanitizePlainText(proposal.objective, 2_000),
        generatedReason: "Kinlume proposed these roles using current public skill evidence. Open roles count toward overall coverage; invitations require a separate explicit action.",
        compatibility,
        visibility,
        members: { create: members.map((member) => ({ userId: member.id, role: member.role, selectionReason: member.reason, compatibility: member.compatibility, status: "PROPOSED" })) },
        conversation: { create: { kind: "CONSTELLATION", title: sanitizePlainText(proposal.objective, 120), participants: { create: { userId } } } },
      },
      include: createdConstellationInclude,
    });
    // The row lock and this write are in the same serializable transaction as
    // creation: concurrent retries can produce only one saved constellation.
    await tx.auditLog.update({ where: { id: resolvedProposalId }, data: { metadata: { ...proposal, savedConstellationId: constellation.id, savedGaps: uniqueGaps, savedSelection: selection } } });
    await tx.analyticsEvent.create({ data: { userId, type: "CONSTELLATION_CREATED", metadata: { constellationId: constellation.id, memberCount: members.length } } });
    return { constellation, gaps: uniqueGaps };
    },
  });
}

export async function inviteConstellationMembers(userId: string, constellationId: string, userIds: string[]) {
  const constellation = await prisma.constellation.findUnique({ where: { id: constellationId }, include: { conversation: true } });
  if (!constellation) throw notFound("Constellation");
  if (constellation.creatorId !== userId) throw forbidden("Only the creator can invite constellation members");
  const requestedIds = [...new Set(userIds)].filter((invitedId) => invitedId !== userId);
  const invited = await serializableTransaction(async (tx) => {
    const eligibleMembers = await tx.constellationMember.findMany({
      where: {
        constellationId,
        userId: { in: requestedIds },
        status: "PROPOSED",
        user: discoverableUserWhere(userId),
      },
      select: { id: true, userId: true },
    });
    let count = 0;
    for (const member of eligibleMembers) {
      const transitioned = await tx.constellationMember.updateMany({ where: { id: member.id, status: "PROPOSED" }, data: { status: "INVITED", invitedAt: new Date() } });
      if (!transitioned.count) continue;
      await createNotificationWithEvent(tx, {
        idempotencyKey: `constellation.invited:${member.id}:${member.userId}`,
        recipientId: member.userId,
        actorId: userId,
        type: "CONSTELLATION_INVITATION_CREATED",
        sourceType: "CONSTELLATION_MEMBER",
        sourceId: member.id,
        payload: { constellationId, membershipId: member.id },
        notification: {
          type: "CONSTELLATION_INVITE",
          title: "Constellation invitation",
          body: constellation.objective.slice(0, 180),
          actionUrl: `/constellations/${constellationId}`,
          metadata: { constellationId, membershipId: member.id },
        },
      });
      count += 1;
    }
    await tx.constellation.update({ where: { id: constellationId }, data: { status: "INVITING" } });
    return count;
  });
  return { invited };
}

export async function respondToConstellationInvite(userId: string, constellationId: string, accept: boolean) {
  return serializableTransaction(async (tx) => {
    const member = await tx.constellationMember.findFirst({
      where: {
        constellationId,
        userId,
        status: "INVITED",
        constellation: { creator: publicActorWhere(userId) },
      },
      include: { constellation: { include: { conversation: true } } },
    });
    if (!member) throw notFound("Constellation invitation");
    const transitioned = await tx.constellationMember.updateMany({ where: { id: member.id, status: "INVITED" }, data: { status: accept ? "ACCEPTED" : "DECLINED", respondedAt: new Date(), joinedAt: accept ? new Date() : null } });
    if (!transitioned.count) throw notFound("Constellation invitation");
    if (accept && member.constellation.conversation) await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: member.constellation.conversation.id, userId } }, create: { conversationId: member.constellation.conversation.id, userId }, update: { status: "ACTIVE", leftAt: null } });
    if (accept) await tx.constellation.update({ where: { id: constellationId }, data: { status: "ACTIVE" } });
    const status = accept ? "ACCEPTED" : "DECLINED";
    await appendEngagementEvent(tx, {
      idempotencyKey: `constellation.invitation.${status.toLowerCase()}:${member.id}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "CONSTELLATION_INVITATION_UPDATED",
      sourceType: "CONSTELLATION_MEMBER",
      sourceId: member.id,
      payload: { constellationId, membershipId: member.id, status },
    });
    if (member.constellation.creatorId !== userId) await createNotificationWithEvent(tx, {
      idempotencyKey: `constellation.invitation.${status.toLowerCase()}:${member.id}:${member.constellation.creatorId}`,
      recipientId: member.constellation.creatorId,
      actorId: userId,
      type: "CONSTELLATION_INVITATION_UPDATED",
      sourceType: "CONSTELLATION_MEMBER",
      sourceId: member.id,
      payload: { constellationId, membershipId: member.id, status },
      notification: {
        type: "CONSTELLATION_INVITE",
        title: accept ? "Constellation invitation accepted" : "Constellation invitation declined",
        body: accept ? "An invited collaborator joined your constellation." : "An invited collaborator declined your constellation.",
        actionUrl: `/constellations/${constellationId}`,
        metadata: { constellationId, membershipId: member.id, status },
      },
    });
    return tx.constellationMember.findUniqueOrThrow({ where: { id: member.id } });
  });
}

async function requireCollaborator(userId: string, constellationId: string) {
  await assertModeratedSubjectVisible("CONSTELLATION", constellationId);
  const constellation = await prisma.constellation.findFirst({
    where: {
      id: constellationId,
      OR: [
        { creatorId: userId },
        { creator: publicActorWhere(userId), members: { some: { userId, status: "ACCEPTED" } } },
      ],
    },
  });
  if (!constellation) throw notFound("Constellation");
  return constellation;
}

export async function listConstellationMessages(userId: string, constellationId: string, limit: number) {
  await requireCollaborator(userId, constellationId);
  const restrictions = await activeRestrictionSet(["CONSTELLATION_MESSAGE", ...identityModerationSubjects]);
  return prisma.constellationMessage.findMany({
    where: { constellationId, id: { notIn: [...restrictions.ids("CONSTELLATION_MESSAGE")] } },
    include: { sender: { select: { id: true, profile: { select: { id: true, firstName: true, lastName: true, avatarUrl: true, avatarStorageObjectId: true } }, preference: { select: { defaultProfileVisibility: true } }, profilePrivacy: { select: { field: true, visibility: true } } } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit,
  }).then((messages) => messages.reverse().map(({ sender, ...message }) => ({ ...message, sender: projectCollaborationIdentity(sender, userId, restrictions) })));
}

export async function postConstellationMessage(userId: string, constellationId: string, input: { body: string; clientMutationId: string }) {
  await requireCollaborator(userId, constellationId);
  const body = sanitizePlainText(input.body, 8_000);
  if (!body) throw badRequest("Message cannot be empty");
  const replay = await prisma.constellationMessage.findUnique({ where: { constellationId_senderId_clientMutationId: { constellationId, senderId: userId, clientMutationId: input.clientMutationId } } });
  if (replay) {
    if (replay.sanitizedBody !== body) throw conflict("This message mutation ID was already used with different content");
    await assertModeratedSubjectVisible("CONSTELLATION_MESSAGE", replay.id);
    return replay;
  }
  const messageId = `constellation_message_${createHash("sha256").update(`${constellationId}\0${userId}\0${input.clientMutationId}`).digest("hex")}`;
  try {
    return await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: () => evaluateContent({ actorId: userId, surface: "CONSTELLATION_MESSAGE", content: body, sourceId: messageId }),
      subject: { type: "CONSTELLATION_MESSAGE", id: messageId },
      evidence: { content: body },
      authorize: async (tx) => {
        if (!await tx.constellation.findFirst({ where: { id: constellationId, OR: [{ creatorId: userId }, { members: { some: { userId, status: "ACCEPTED" } } }] }, select: { id: true } })) throw notFound("Constellation");
      },
      publish: async (tx) => {
      const constellation = await tx.constellation.findFirst({
        where: { id: constellationId, OR: [{ creatorId: userId }, { members: { some: { userId, status: "ACCEPTED" } } }] },
        select: { creatorId: true },
      });
      if (!constellation) throw notFound("Constellation");
      const existing = await tx.constellationMessage.findUnique({
        where: { constellationId_senderId_clientMutationId: { constellationId, senderId: userId, clientMutationId: input.clientMutationId } },
      });
      if (existing) {
        if (existing.sanitizedBody !== body) throw conflict("This message mutation ID was already used with different content");
        return existing;
      }
      const message = await tx.constellationMessage.create({ data: { id: messageId, constellationId, senderId: userId, body, sanitizedBody: body, clientMutationId: input.clientMutationId } });
      await tx.constellation.update({ where: { id: constellationId }, data: { updatedAt: new Date() } });
      const members = await tx.constellationMember.findMany({ where: { constellationId, userId: { not: userId }, status: "ACCEPTED" }, select: { userId: true } });
      const recipientIds = new Set(members.map(({ userId: recipientId }) => recipientId));
      if (constellation.creatorId !== userId) recipientIds.add(constellation.creatorId);
      await appendEngagementEvent(tx, {
        idempotencyKey: `constellation.message.created:${constellationId}:${userId}:${input.clientMutationId}:${userId}`,
        recipientId: userId,
        actorId: userId,
        type: "CONSTELLATION_MESSAGE_CREATED",
        sourceType: "CONSTELLATION_MESSAGE",
        sourceId: message.id,
        payload: { constellationId, messageId: message.id },
      });
      if (recipientIds.size) await createNotificationsWithEvents(tx, [...recipientIds].map((recipientId) => ({
        idempotencyKey: `constellation.message.created:${constellationId}:${userId}:${input.clientMutationId}:${recipientId}`,
        recipientId,
        actorId: userId,
        type: "CONSTELLATION_MESSAGE_CREATED" as const,
        sourceType: "CONSTELLATION_MESSAGE" as const,
        sourceId: message.id,
        payload: { constellationId, messageId: message.id },
        notification: {
          type: "MESSAGE" as const,
          title: "Constellation update",
          body: "Open the constellation to read the update.",
          actionUrl: `/constellations/${constellationId}`,
          metadata: { constellationId, messageId: message.id },
        },
      })));
      return message;
      },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const existing = await prisma.constellationMessage.findUnique({
      where: { constellationId_senderId_clientMutationId: { constellationId, senderId: userId, clientMutationId: input.clientMutationId } },
    });
    if (!existing || existing.sanitizedBody !== body) throw conflict("This message mutation ID was already used with different content");
    return existing;
  }
}

export async function createConstellationTask(userId: string, constellationId: string, input: { title: string; description?: string | null; assigneeId?: string | null; dueAt?: string | null }) {
  const constellation = await requireCollaborator(userId, constellationId);
  if (input.assigneeId) {
    const assignable = input.assigneeId === constellation.creatorId || await prisma.constellationMember.count({ where: { constellationId, userId: input.assigneeId, status: "ACCEPTED" } });
    if (!assignable) throw badRequest("Tasks can only be assigned to accepted constellation members");
  }
  const id = randomUUID();
  const title = sanitizePlainText(input.title, 240);
  const description = input.description ? sanitizePlainText(input.description, 2_000) : input.description;
  const content = `${title}\n${description ?? ""}`;
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "CONSTELLATION_TASK", content, sourceId: id }),
    subject: { type: "CONSTELLATION_TASK", id },
    evidence: { content },
    authorize: async (tx) => {
      const current = await tx.constellation.findFirst({ where: { id: constellationId, OR: [{ creatorId: userId }, { members: { some: { userId, status: "ACCEPTED" } } }] }, select: { creatorId: true } });
      if (!current) throw notFound("Constellation");
      if (input.assigneeId && input.assigneeId !== current.creatorId && !await tx.constellationMember.count({ where: { constellationId, userId: input.assigneeId, status: "ACCEPTED" } })) throw badRequest("Tasks can only be assigned to accepted constellation members");
    },
    publish: async (tx) => {
    const task = await tx.constellationTask.create({ data: { id, constellationId, creatorId: userId, title, description, assigneeId: input.assigneeId, dueAt: input.dueAt ? new Date(input.dueAt) : undefined } });
    await tx.constellation.update({ where: { id: constellationId }, data: { updatedAt: new Date() } });
      return task;
    },
  });
}

export async function updateConstellationTask(userId: string, constellationId: string, taskId: string, input: { status?: "TODO" | "IN_PROGRESS" | "BLOCKED" | "DONE"; assigneeId?: string | null }) {
  await assertModeratedSubjectVisible("CONSTELLATION_TASK", taskId);
  const constellation = await requireCollaborator(userId, constellationId);
  const task = await prisma.constellationTask.findFirst({ where: { id: taskId, constellationId }, select: { id: true } });
  if (!task) throw notFound("Constellation task");
  if (input.assigneeId) {
    const assignable = input.assigneeId === constellation.creatorId || await prisma.constellationMember.count({ where: { constellationId, userId: input.assigneeId, status: "ACCEPTED" } });
    if (!assignable) throw badRequest("Tasks can only be assigned to accepted constellation members");
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.constellationTask.update({ where: { id: taskId }, data: input });
    await tx.constellation.update({ where: { id: constellationId }, data: { updatedAt: new Date() } });
    return updated;
  });
}

export async function updateConstellationNotes(userId: string, constellationId: string, sharedNotes: string | null) {
  await requireCollaborator(userId, constellationId);
  const clean = sharedNotes ? sanitizePlainText(sharedNotes, 20_000) : sharedNotes;
  if (!clean) return prisma.constellation.update({ where: { id: constellationId }, data: { sharedNotes: clean }, select: { id: true, sharedNotes: true, updatedAt: true } });
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "CONSTELLATION_NOTES", content: clean, sourceId: constellationId }),
    subject: { type: "CONSTELLATION_NOTES", id: constellationId },
    evidence: { content: clean },
    authorize: async (tx) => {
      if (!await tx.constellation.findFirst({ where: { id: constellationId, OR: [{ creatorId: userId }, { members: { some: { userId, status: "ACCEPTED" } } }] }, select: { id: true } })) throw notFound("Constellation");
    },
    publish: (tx) => tx.constellation.update({ where: { id: constellationId }, data: { sharedNotes: clean }, select: { id: true, sharedNotes: true, updatedAt: true } }),
  });
}

export async function facilitateConstellation(userId: string, constellationId: string) {
  const constellation = await requireCollaborator(userId, constellationId);
  const restrictions = await activeRestrictionSet(["CONSTELLATION_MESSAGE", "CONSTELLATION_TASK", "CONSTELLATION_NOTES", ...identityModerationSubjects]);
  const [messages, tasks] = await Promise.all([
    prisma.constellationMessage.findMany({ where: { constellationId, id: { notIn: [...restrictions.ids("CONSTELLATION_MESSAGE")] } }, include: { sender: { select: { id: true, profile: { select: { id: true, firstName: true, lastName: true, avatarUrl: true, avatarStorageObjectId: true } }, preference: { select: { defaultProfileVisibility: true } }, profilePrivacy: { select: { field: true, visibility: true } } } } }, orderBy: { createdAt: "asc" }, take: 100 }),
    prisma.constellationTask.findMany({ where: { constellationId, id: { notIn: [...restrictions.ids("CONSTELLATION_TASK")] } }, orderBy: { createdAt: "asc" } }),
  ]);
  const summary = await summarizeConversation(messages.map(({ sender, sanitizedBody }) => { const projected = projectCollaborationIdentity(sender, userId, restrictions); return { sender: [projected.profile.firstName, projected.profile.lastName].filter(Boolean).join(" ") || "Member", body: sanitizedBody }; }), userId);
  const blockers = tasks.filter(({ status }) => status === "BLOCKED").map(({ title }) => title);
  const nextTask = tasks.find(({ status }) => status === "IN_PROGRESS") ?? tasks.find(({ status }) => status === "TODO");
  return { objective: constellation.objective, summary, blockers, proposedNextStep: nextTask?.title ?? summary.actionItems[0]?.task ?? "Agree on one concrete next step together.", sharedNotesAvailable: !restrictions.has("CONSTELLATION_NOTES", constellationId), sourceCounts: { messages: messages.length, tasks: tasks.length } };
}
