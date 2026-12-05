import { Prisma, Visibility } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import type { OnboardingInput, ProfilePatch } from "@/lib/validation/profile";
import { extractProfile } from "@/ai/services/nexus-ai";
import { upsertCatalogItem } from "./catalog-service";
import { publicActorWhere } from "./user-eligibility";
import { updateIdentityGraph } from "./profile-graph-service";
import { evaluateContent, type ModerationEvaluation } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible } from "./moderation-projection-service";

const ownProfileInclude = Prisma.validator<Prisma.UserInclude>()({
  profile: true,
  preference: true,
  profilePrivacy: true,
  goals: { include: { goal: true } },
  skills: { include: { skill: true } },
  interests: { include: { interest: true } },
  needs: { include: { need: true } },
  offers: { include: { offer: true } },
  intents: { include: { intent: true } },
  projects: { include: { project: true } },
  reputation: true,
  journeys: { include: { posts: { orderBy: { createdAt: "desc" }, take: 3 }, _count: { select: { followers: true } } } },
});

function collectModeratedText(value: unknown, output: string[] = []): string[] {
  if (typeof value === "string") {
    const clean = sanitizePlainText(value, 20_000);
    if (clean) output.push(clean);
  } else if (Array.isArray(value)) {
    for (const item of value) collectModeratedText(item, output);
  } else if (value && typeof value === "object") {
    for (const nested of Object.values(value)) collectModeratedText(nested, output);
  }
  return output;
}

function moderatedProfileText(...values: unknown[]): string {
  return collectModeratedText(values).join("\n").slice(0, 65_536);
}

export async function getOwnProfile(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: ownProfileInclude,
  });
  if (!user) throw notFound("User");
  const { passwordHash: _passwordHash, ...safeUser } = user;
  void _passwordHash;
  return safeUser;
}

export async function updateOwnProfile(userId: string, input: ProfilePatch) {
  const { preferences, fieldPrivacy, discoverable, discoveryMode, identityGraph, ...profileInput } = input;
  const cleanProfile = Object.fromEntries(
    Object.entries(profileInput).map(([key, value]) => [key, typeof value === "string" ? sanitizePlainText(value) : value]),
  ) as Prisma.ProfileUpdateInput;
  if (cleanProfile.firstName === "" || cleanProfile.lastName === "") throw badRequest("First and last names must contain text");
  const current = await prisma.profile.findUnique({ where: { userId }, select: { id: true } });
  if (!current) throw notFound("Profile");
  const profileText = moderatedProfileText(profileInput);
  const graphText = moderatedProfileText(identityGraph);
  const content = [profileText, graphText].filter(Boolean).join("\n");
  const subject = profileText
    ? { type: "PROFILE" as const, id: current.id, surface: "PROFILE" as const }
    : { type: "PROFILE_GRAPH" as const, id: userId, surface: "PROFILE_GRAPH" as const };
  const publish = async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("User");
    if (identityGraph) await updateIdentityGraph(tx, userId, identityGraph);
    if (Object.keys(cleanProfile).length) {
      await tx.profile.update({ where: { userId }, data: cleanProfile });
    }
    if (discoverable !== undefined || discoveryMode !== undefined) {
      await tx.user.update({ where: { id: userId }, data: { discoverable, discoveryMode } });
    }
    if (preferences) {
      await tx.userPreference.upsert({ where: { userId }, create: { userId, ...preferences }, update: preferences });
    }
    if (fieldPrivacy) {
      await Promise.all(Object.entries(fieldPrivacy).map(([field, visibility]) =>
        tx.profileFieldPrivacy.upsert({
          where: { userId_field: { userId, field } },
          create: { userId, field, visibility },
          update: { visibility },
        }),
      ));
    }
  };
  if (content) {
    await executeModeratedMutation({
      evaluate: () => evaluateContent({ actorId: userId, surface: subject.surface, content, sourceId: subject.id }),
      subject: { type: subject.type, id: subject.id },
      evidence: { content },
      authorize: async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("User");
      },
      publish,
    });
  } else await prisma.$transaction(publish, { timeout: 20_000 });
  return getOwnProfile(userId);
}

export async function completeOnboarding(userId: string, input: OnboardingInput) {
  const currentUser = await prisma.user.findUnique({ where: { id: userId }, select: { onboardingCompleted: true, profile: { select: { id: true } } } });
  if (!currentUser?.profile) throw notFound("User");
  const moderationContent = moderatedProfileText(input.profile, input.goals, input.skills, input.interests, input.needs, input.offers, input.intents, input.freeForm);
  let evaluation: ModerationEvaluation | null = null;
  if (moderationContent) evaluation = await evaluateContent({ actorId: userId, surface: "ONBOARDING", content: moderationContent, sourceId: currentUser.profile.id });
  const extracted = input.freeForm ? await extractProfile(input.freeForm, userId) : null;
  const profileVisibility = input.preferences?.defaultProfileVisibility ?? Visibility.MATCHING_ONLY;
  const goals = input.goals.length ? input.goals : (extracted?.goals ?? []).map((name) => ({ name, visibility: input.preferences?.defaultGoalVisibility ?? Visibility.MATCHING_ONLY, description: undefined }));
  const skills = input.skills.length ? input.skills : (extracted?.skills ?? []).map((name) => ({ name, visibility: profileVisibility, proficiency: "INTERMEDIATE" as const }));
  const interests = input.interests.length ? input.interests : (extracted?.interests ?? []).map((name) => ({ name, visibility: profileVisibility, description: undefined }));
  const needs = input.needs.length ? input.needs : (extracted?.needs ?? []).map((name) => ({ name, visibility: input.preferences?.defaultNeedVisibility ?? Visibility.MATCHING_ONLY, description: undefined }));
  const offers = input.offers.length ? input.offers : (extracted?.offers ?? []).map((name) => ({ name, visibility: input.preferences?.defaultOfferVisibility ?? profileVisibility, description: undefined }));

  const publish = async (tx: Prisma.TransactionClient) => {
    if (input.profile || extracted?.headline) {
      const profileData = { ...input.profile, ...(input.profile?.headline || !extracted?.headline ? {} : { headline: extracted.headline }) };
      await tx.profile.update({ where: { userId }, data: profileData });
    }
    if (input.preferences) {
      await tx.userPreference.upsert({ where: { userId }, create: { userId, ...input.preferences }, update: input.preferences });
    }
    for (const item of goals) {
      const entity = await upsertCatalogItem(item.name, "goal", (slug, name) => tx.goal.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      await tx.userGoal.upsert({ where: { userId_goalId: { userId, goalId: entity.id } }, create: { userId, goalId: entity.id, description: item.description, visibility: item.visibility }, update: { description: item.description, visibility: item.visibility, status: "ACTIVE" } });
    }
    for (const item of skills) {
      const entity = await upsertCatalogItem(item.name, "skill", (slug, name) => tx.skill.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      await tx.userSkill.upsert({ where: { userId_skillId: { userId, skillId: entity.id } }, create: { userId, skillId: entity.id, proficiency: item.proficiency, visibility: item.visibility }, update: { proficiency: item.proficiency, visibility: item.visibility } });
    }
    for (const item of interests) {
      const entity = await upsertCatalogItem(item.name, "interest", (slug, name) => tx.interest.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      await tx.userInterest.upsert({ where: { userId_interestId: { userId, interestId: entity.id } }, create: { userId, interestId: entity.id, visibility: item.visibility }, update: { visibility: item.visibility } });
    }
    for (const item of needs) {
      const entity = await upsertCatalogItem(item.name, "need", (slug, name) => tx.need.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      await tx.userNeed.upsert({ where: { userId_needId: { userId, needId: entity.id } }, create: { userId, needId: entity.id, description: item.description, visibility: item.visibility }, update: { description: item.description, visibility: item.visibility, status: "ACTIVE" } });
    }
    for (const item of offers) {
      const entity = await upsertCatalogItem(item.name, "offer", (slug, name) => tx.offer.upsert({ where: { slug }, create: { slug, name, category: "self-reported" }, update: {} }));
      await tx.userOffer.upsert({ where: { userId_offerId: { userId, offerId: entity.id } }, create: { userId, offerId: entity.id, description: item.description, visibility: item.visibility }, update: { description: item.description, visibility: item.visibility, status: "ACTIVE" } });
    }
    for (const item of input.intents) {
      const entity = await upsertCatalogItem(item.name, "intent", (slug, name) => tx.intent.upsert({ where: { slug }, create: { slug, name, relationshipType: item.relationshipType }, update: {} }));
      await tx.userIntent.upsert({ where: { userId_intentId: { userId, intentId: entity.id } }, create: { userId, intentId: entity.id, visibility: item.visibility }, update: { visibility: item.visibility, status: "ACTIVE" } });
    }
    if (input.fieldPrivacy) {
      for (const [field, visibility] of Object.entries(input.fieldPrivacy)) {
        await tx.profileFieldPrivacy.upsert({ where: { userId_field: { userId, field } }, create: { userId, field, visibility }, update: { visibility } });
      }
    }
    await tx.user.update({ where: { id: userId }, data: { onboardingCompleted: true, onboardingCompletedAt: new Date() } });
    if (!currentUser.onboardingCompleted) await tx.referral.updateMany({ where: { recipientId: userId, status: "REGISTERED" }, data: { status: "ONBOARDED", onboardedAt: new Date() } });
    if (!currentUser.onboardingCompleted) await tx.analyticsEvent.createMany({ data: [{ userId, type: "ONBOARDING_COMPLETED" }, { userId, type: "PROFILE_COMPLETED" }] });
  };
  if (evaluation) {
    await executeModeratedMutation({
      evaluate: async () => evaluation!,
      subject: { type: "PROFILE", id: currentUser.profile.id },
      evidence: { content: moderationContent },
      authorize: async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
        if (!await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } })) throw notFound("User");
      },
      publish,
    });
  } else await prisma.$transaction(publish);
  return { profile: await getOwnProfile(userId), extraction: extracted };
}

export async function getVisibleProfile(viewerId: string, targetId: string) {
  if (viewerId === targetId) return getOwnProfile(viewerId);
  await assertModeratedSubjectVisible("USER", targetId);
  const targetProfile = await prisma.profile.findUnique({ where: { userId: targetId }, select: { id: true } });
  if (!targetProfile) throw notFound("Profile");
  await assertModeratedSubjectVisible("PROFILE", targetProfile.id);
  const restrictions = await activeRestrictionSet(["PROFILE_GRAPH", "NEED", "OFFER", "JOURNEY", "JOURNEY_POST", "STORAGE_OBJECT"]);
  const [connected, blocked] = await Promise.all([
    prisma.connection.count({
      where: {
        status: "ACTIVE",
        OR: [{ userAId: viewerId, userBId: targetId }, { userAId: targetId, userBId: viewerId }],
      },
    }),
    prisma.block.count({
      where: { OR: [{ blockerId: viewerId, blockedId: targetId }, { blockerId: targetId, blockedId: viewerId }] },
    }),
  ]);
  if (blocked) throw notFound("Profile");
  const allowed: Visibility[] = connected ? [Visibility.PUBLIC, Visibility.CONNECTIONS_ONLY] : [Visibility.PUBLIC];
  const target = await prisma.user.findFirst({
    where: {
      id: targetId,
      ...publicActorWhere(viewerId),
      discoveryMode: connected ? { not: "OPTED_OUT" } : "VISIBLE",
      ...(connected ? {} : { discoverable: true }),
    },
    select: {
      id: true,
      profile: true,
      preference: true,
      profilePrivacy: true,
      goals: { where: { visibility: { in: allowed }, status: "ACTIVE" }, include: { goal: true } },
      skills: { where: { visibility: { in: allowed } }, include: { skill: true } },
      interests: { where: { visibility: { in: allowed } }, include: { interest: true } },
      needs: { where: { id: { notIn: [...restrictions.ids("NEED")] }, visibility: { in: allowed }, status: "ACTIVE" }, include: { need: true } },
      offers: { where: { id: { notIn: [...restrictions.ids("OFFER")] }, visibility: { in: allowed }, status: "ACTIVE" }, include: { offer: true } },
      projects: {
        where: {
          visibility: { in: allowed },
          // A profile membership is not permission to publish a private project.
          project: { OR: [
            { visibility: "PUBLIC" },
            { visibility: "CONNECTIONS_ONLY", OR: [
              { creatorId: viewerId },
              { creator: { OR: [
                { connectionsAsA: { some: { userBId: viewerId, status: "ACTIVE" } } },
                { connectionsAsB: { some: { userAId: viewerId, status: "ACTIVE" } } },
              ] } },
            ] },
          ] },
        },
        include: { project: true },
      },
      reputation: { select: { category: true, score: true, signalCount: true } },
      journeys: { where: { id: { notIn: [...restrictions.ids("JOURNEY")] }, visibility: { in: allowed }, status: "ACTIVE" }, include: { posts: { where: { id: { notIn: [...restrictions.ids("JOURNEY_POST")] } }, orderBy: { createdAt: "desc" }, take: 3 }, _count: { select: { followers: true } } } },
    },
  });
  if (!target || !target.profile) throw notFound("Profile");
  if (!connected && target.preference?.defaultProfileVisibility === "PRIVATE") throw notFound("Profile");

  const privacy = new Map(target.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const canSeeField = (field: string) => allowed.includes(privacy.get(field) ?? target.preference?.defaultProfileVisibility ?? Visibility.PUBLIC);
  const canSeeLocation = canSeeField("location") && allowed.includes(target.preference?.locationVisibility ?? Visibility.MATCHING_ONLY);
  return {
    id: target.id,
    profile: {
      firstName: canSeeField("name") ? target.profile.firstName : null,
      lastName: canSeeField("name") ? target.profile.lastName : null,
      headline: canSeeField("headline") ? target.profile.headline : null,
      bio: canSeeField("bio") ? target.profile.bio : null,
      avatarUrl: canSeeField("avatarUrl")
        && (!target.profile.avatarStorageObjectId || !restrictions.has("STORAGE_OBJECT", target.profile.avatarStorageObjectId))
        ? target.profile.avatarUrl
        : null,
      ageRange: canSeeField("ageRange") ? target.profile.ageRange : null,
      city: canSeeLocation ? target.profile.city : null,
      country: canSeeLocation ? target.profile.country : null,
      languages: canSeeField("languages") ? target.profile.languages : [],
      currentFocus: canSeeField("currentFocus") ? target.profile.currentFocus : null,
      currentBuilding: canSeeField("currentBuilding") ? target.profile.currentBuilding : null,
      currentLearning: canSeeField("currentLearning") ? target.profile.currentLearning : null,
      currentExploring: canSeeField("currentExploring") ? target.profile.currentExploring : null,
    },
    goals: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.goals,
    skills: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.skills,
    interests: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.interests,
    needs: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.needs,
    offers: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.offers,
    projects: restrictions.has("PROFILE_GRAPH", targetId) ? [] : target.projects,
    reputation: target.reputation,
    journeys: target.journeys,
  };
}
