import { Prisma, Visibility } from "@prisma/client";
import type { MatchingProfile } from "@/domain/matching";

const matchingVisibility = { in: [Visibility.PUBLIC, Visibility.MATCHING_ONLY] };

/** Private graph labels never enter ranking. */
export const matchingGraphInclude = Prisma.validator<Prisma.UserInclude>()({
  profile: true,
  preference: true,
  profilePrivacy: true,
  goals: { where: { status: "ACTIVE", visibility: matchingVisibility }, include: { goal: true } },
  skills: { where: { visibility: matchingVisibility }, include: { skill: true } },
  interests: { where: { visibility: matchingVisibility }, include: { interest: true } },
  needs: { where: { status: "ACTIVE", visibility: matchingVisibility }, include: { need: true } },
  offers: { where: { status: "ACTIVE", visibility: matchingVisibility }, include: { offer: true } },
  intents: { where: { status: "ACTIVE", visibility: matchingVisibility }, include: { intent: true } },
});

export type MatchingGraphUser = Prisma.UserGetPayload<{ include: typeof matchingGraphInclude }>;

export function matchingFieldVisibility(user: MatchingGraphUser, field: string) {
  return user.profilePrivacy.find((rule) => rule.field === field)?.visibility
    ?? user.preference?.defaultProfileVisibility ?? Visibility.PUBLIC;
}

export function matchingProfile(user: MatchingGraphUser): MatchingProfile {
  const allowed = (field: string) => [Visibility.PUBLIC, Visibility.MATCHING_ONLY].some((value) => value === matchingFieldVisibility(user, field));
  const locationAllowed = allowed("location") && [Visibility.PUBLIC, Visibility.MATCHING_ONLY].some((value) => value === user.preference?.locationVisibility);
  return {
    goals: user.goals.map(({ goal }) => goal.name),
    skills: user.skills.map(({ skill }) => skill.name),
    interests: user.interests.map(({ interest }) => interest.name),
    needs: user.needs.map(({ need }) => need.name),
    offers: user.offers.map(({ offer }) => offer.name),
    intents: [...new Set([...user.intents.map(({ intent }) => intent.relationshipType), ...(user.preference?.relationshipTypes ?? [])])],
    communicationPreferences: user.preference?.communicationModes ?? [],
    availability: allowed("availability") ? user.profile?.availability : null,
    timezone: allowed("availability") && allowed("timezone") && locationAllowed ? user.profile?.timezone : null,
    city: locationAllowed ? user.profile?.city : null,
    country: locationAllowed ? user.profile?.countryCode ?? user.profile?.country : null,
    remoteOkay: user.preference?.remoteOkay,
  };
}

/** Explicit DTO: never spread a User, Profile, or stored AI explanation. */
export function publicMatchingCandidate(user: MatchingGraphUser, restrictedStorageObjectIds: ReadonlySet<string> = new Set()) {
  const allowed = (field: string) => matchingFieldVisibility(user, field) === Visibility.PUBLIC;
  const locationAllowed = allowed("location") && user.preference?.locationVisibility === Visibility.PUBLIC;
  return {
    id: user.id,
    name: allowed("name") ? [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(" ") || "Kinlume member" : "Kinlume member",
    avatarUrl: allowed("avatarUrl")
      && (!user.profile?.avatarStorageObjectId || !restrictedStorageObjectIds.has(user.profile.avatarStorageObjectId))
      ? user.profile?.avatarUrl ?? null
      : null,
    headline: allowed("headline") ? user.profile?.headline ?? null : null,
    location: locationAllowed ? [user.profile?.city, user.profile?.country].filter(Boolean).join(", ") || null : null,
    building: allowed("currentBuilding") ? user.profile?.currentBuilding ?? null : null,
    goals: user.goals.filter(({ visibility }) => visibility === Visibility.PUBLIC).map(({ goal }) => goal.name),
    skills: user.skills.filter(({ visibility }) => visibility === Visibility.PUBLIC).map(({ skill }) => skill.name),
    needs: user.needs.filter(({ visibility }) => visibility === Visibility.PUBLIC).map(({ need }) => need.name),
    offers: user.offers.filter(({ visibility }) => visibility === Visibility.PUBLIC).map(({ offer }) => offer.name),
  };
}
