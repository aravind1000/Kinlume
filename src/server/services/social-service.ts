import { createHash } from "node:crypto";
import { Prisma, type ExpertServiceType, type Visibility } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { upsertCatalogItem } from "./catalog-service";
import { discoverableUserWhere } from "./user-eligibility";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";

const socialIdentitySelect = Prisma.validator<Prisma.UserSelect>()({
  id: true,
  profile: true,
  preference: true,
  profilePrivacy: true,
});

type SocialIdentity = Prisma.UserGetPayload<{ select: typeof socialIdentitySelect }>;

function safeIdentity(rawUser: SocialIdentity, viewerId: string, restrictions: ActiveRestrictionSet) {
  const user = projectModeratedIdentity(rawUser, restrictions);
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visible = (field: string) => user.id === viewerId || (privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC") === "PUBLIC";
  return {
    id: user.id,
    profile: {
      firstName: visible("name") ? user.profile?.firstName ?? null : null,
      lastName: visible("name") ? user.profile?.lastName ?? null : null,
      headline: visible("headline") ? user.profile?.headline ?? null : null,
      avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl ?? null : null,
    },
  };
}

function safePublicUser(viewerId: string): Prisma.UserWhereInput {
  return discoverableUserWhere(viewerId);
}

function stableMemberSubject(prefix: string, userId: string, catalogId: string): string {
  return `${prefix}_${createHash("sha256").update(`${userId}\0${catalogId}`).digest("hex")}`;
}

async function authorizeActiveMember(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const user = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } });
  if (!user) throw notFound("Member");
}

export async function listNeeds(userId: string, mine: boolean, limit: number) {
  const restrictions = await activeRestrictionSet(["NEED", ...identityModerationSubjects]);
  const needs = await prisma.userNeed.findMany({ where: { ...(mine ? { userId, status: "ACTIVE" as const } : { visibility: "PUBLIC" as const, status: "ACTIVE" as const, user: safePublicUser(userId) }), id: { notIn: [...restrictions.ids("NEED")] } }, include: { need: true, user: { select: socialIdentitySelect } }, orderBy: { createdAt: "desc" }, take: limit });
  return needs.map(({ user, ...need }) => ({ ...need, user: safeIdentity(user, userId, restrictions) }));
}

export async function createNeed(userId: string, input: { name: string; description?: string; timeframe?: string; visibility: Visibility }) {
  const cleanName = sanitizePlainText(input.name, 120);
  const content = `${cleanName}\n${sanitizePlainText(input.description ?? "", 1_000)}\n${sanitizePlainText(input.timeframe ?? "", 120)}`;
  const need = await upsertCatalogItem(cleanName, "need", (slug, name) => prisma.need.upsert({ where: { slug }, create: { slug, name, category: "member-request" }, update: {} }));
  const existing = await prisma.userNeed.findUnique({ where: { userId_needId: { userId, needId: need.id } }, select: { id: true } });
  const subjectId = existing?.id ?? stableMemberSubject("need", userId, need.id);
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "NEED", content, sourceId: subjectId }),
    subject: { type: "NEED", id: subjectId },
    evidence: { content },
    authorize: (tx) => authorizeActiveMember(tx, userId),
    publish: async (tx) => {
    const data = { description: input.description ? sanitizePlainText(input.description, 1_000) : undefined, timeframe: input.timeframe ? sanitizePlainText(input.timeframe, 120) : undefined, visibility: input.visibility, status: "ACTIVE" as const };
      return tx.userNeed.upsert({ where: { userId_needId: { userId, needId: need.id } }, create: { id: subjectId, userId, needId: need.id, ...data }, update: data, include: { need: true } });
    },
  });
}

export async function listOffers(userId: string, mine: boolean, limit: number) {
  const restrictions = await activeRestrictionSet(["OFFER", ...identityModerationSubjects]);
  const offers = await prisma.userOffer.findMany({ where: { ...(mine ? { userId, status: "ACTIVE" as const } : { visibility: "PUBLIC" as const, status: "ACTIVE" as const, user: safePublicUser(userId) }), id: { notIn: [...restrictions.ids("OFFER")] } }, include: { offer: true, user: { select: socialIdentitySelect } }, orderBy: { createdAt: "desc" }, take: limit });
  return offers.map(({ user, ...offer }) => ({ ...offer, user: safeIdentity(user, userId, restrictions) }));
}

export async function createOffer(userId: string, input: { name: string; description?: string; availability?: string; visibility: Visibility }) {
  const cleanName = sanitizePlainText(input.name, 120);
  const content = `${cleanName}\n${sanitizePlainText(input.description ?? "", 1_000)}\n${sanitizePlainText(input.availability ?? "", 120)}`;
  const offer = await upsertCatalogItem(cleanName, "offer", (slug, name) => prisma.offer.upsert({ where: { slug }, create: { slug, name, category: "member-offer" }, update: {} }));
  const existing = await prisma.userOffer.findUnique({ where: { userId_offerId: { userId, offerId: offer.id } }, select: { id: true } });
  const subjectId = existing?.id ?? stableMemberSubject("offer", userId, offer.id);
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "OFFER", content, sourceId: subjectId }),
    subject: { type: "OFFER", id: subjectId },
    evidence: { content },
    authorize: (tx) => authorizeActiveMember(tx, userId),
    publish: async (tx) => {
    const data = { description: input.description ? sanitizePlainText(input.description, 1_000) : undefined, availability: input.availability ? sanitizePlainText(input.availability, 120) : undefined, visibility: input.visibility, status: "ACTIVE" as const };
      return tx.userOffer.upsert({ where: { userId_offerId: { userId, offerId: offer.id } }, create: { id: subjectId, userId, offerId: offer.id, ...data }, update: data, include: { offer: true } });
    },
  });
}

export { listJourneys, listJourneyPage, getJourney, createJourney, updateJourney, listJourneyPosts, addJourneyPost, updateJourneyPost, deleteJourneyPost, followJourney, unfollowJourney } from "./journey-service";

export async function listExperts(userId: string, limit: number) {
  const restrictions = await activeRestrictionSet(["EXPERT_PROFILE", ...identityModerationSubjects]);
  const experts = await prisma.expertProfile.findMany({ where: { id: { notIn: [...restrictions.ids("EXPERT_PROFILE")] }, enabled: true, user: safePublicUser(userId) }, include: { services: { where: { enabled: true } }, user: { select: { ...socialIdentitySelect, reputation: { select: { category: true, score: true, signalCount: true } } } } }, take: limit });
  return experts.map(({ user, ...expert }) => ({ ...expert, user: { ...safeIdentity(user, userId, restrictions), reputation: user.reputation } }));
}

export async function updateExpertProfile(userId: string, input: { enabled: boolean; summary?: string | null; currency: string; services: { type: ExpertServiceType; title: string; durationMinutes?: number | null; priceMinor?: number | null; enabled: boolean }[] }) {
  const moderationText = `${input.summary ?? ""}\n${input.services.map(({ title }) => title).join("\n")}`;
  const existing = await prisma.expertProfile.findUnique({ where: { userId }, select: { id: true } });
  const subjectId = existing?.id ?? stableMemberSubject("expert", userId, userId);
  return executeModeratedMutation({
    evaluate: () => evaluateContent({ actorId: userId, surface: "EXPERT_PROFILE", content: moderationText, sourceId: subjectId }),
    subject: { type: "EXPERT_PROFILE", id: subjectId }, evidence: { content: moderationText },
    authorize: (tx) => authorizeActiveMember(tx, userId),
    publish: async (tx) => {
    const profile = await tx.expertProfile.upsert({ where: { userId }, create: { id: subjectId, userId, enabled: input.enabled, summary: input.summary ? sanitizePlainText(input.summary, 2_000) : input.summary, currency: input.currency }, update: { enabled: input.enabled, summary: input.summary ? sanitizePlainText(input.summary, 2_000) : input.summary, currency: input.currency } });
    for (const service of input.services) await tx.expertService.upsert({ where: { expertProfileId_type: { expertProfileId: profile.id, type: service.type } }, create: { expertProfileId: profile.id, type: service.type, title: sanitizePlainText(service.title, 140), durationMinutes: service.durationMinutes, priceMinor: service.priceMinor, enabled: service.enabled }, update: { title: sanitizePlainText(service.title, 140), durationMinutes: service.durationMinutes, priceMinor: service.priceMinor, enabled: service.enabled } });
    return tx.expertProfile.findUnique({ where: { id: profile.id }, include: { services: true } });
    },
  });
}
