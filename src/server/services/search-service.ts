import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";
import { discoverableUserWhere, publicActorWhere } from "./user-eligibility";
import { activeRestrictionSet, moderationExcludedUserIds } from "./moderation-projection-service";

export const searchGroups = ["people", "opportunities", "circles", "events", "projects"] as const;
export type SearchGroup = typeof searchGroups[number];
export type SearchOptions = { type: "all" | SearchGroup; offset: number; exactPhrase?: boolean };

function publicField(field: string): Prisma.UserWhereInput {
  return { OR: [
    { profilePrivacy: { some: { field, visibility: "PUBLIC" } } },
    { profilePrivacy: { none: { field } }, OR: [{ preference: { is: { defaultProfileVisibility: "PUBLIC" } } }, { preference: { is: null } }] },
  ] };
}

export async function globalSearch(userId: string, query: string, limit = 8, options?: SearchOptions) {
  return searchRecords(userId, query, limit, options);
}

/** Re-read only previously returned records, without query expansion or usage charges. */
export async function reprojectSearchSources(userId: string, sources: readonly { type: string; id: string }[]) {
  const groups: Record<string, SearchGroup> = { user: "people", opportunity: "opportunities", circle: "circles", event: "events" };
  const targets = new Map<SearchGroup, string[]>();
  let count = 0;
  for (const source of sources) {
    if (!Object.hasOwn(groups, source.type) || !/^[A-Za-z0-9_-]{1,191}$/.test(source.id)) continue;
    const group = groups[source.type]!;
    const ids = targets.get(group) ?? [];
    if (ids.includes(source.id)) continue;
    ids.push(source.id); targets.set(group, ids);
    if (++count === 12) break;
  }
  return searchRecords(userId, "", 12, { type: "all", offset: 0 }, targets);
}

async function searchRecords(userId: string, query: string, limit = 8, options?: SearchOptions, targets?: ReadonlyMap<SearchGroup, readonly string[]>) {
  limit = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 8;
  const q = query.trim();
  if (targets ? !targets.size : q.length < 2 || q.length > (options ? 160 : 200)) return { people: [], opportunities: [], circles: [], events: [], projects: [] };
  // Match words across public fields without letting private fields establish a hit.
  const terms = targets ? [] : options && !options.exactPhrase ? q.split(/\s+/) : [q];
  const wants = (group: SearchGroup) => targets ? Boolean(targets.get(group)?.length) : !options || options.type === "all" || options.type === group;
  const ids = (group: SearchGroup, excluded: readonly string[]) => ({ notIn: [...excluded], ...(targets ? { in: [...(targets.get(group) ?? [])] } : {}) });
  const paging: { skip?: number; orderBy?: { id: "asc" } } = options ? { skip: Math.max(0, Math.min(1980, Math.trunc(options.offset))), orderBy: { id: "asc" } } : {};
  const eventTerm = (term: string): Prisma.EventWhereInput => ({ OR: [{ title: { contains: term, mode: "insensitive" } }, { description: { contains: term, mode: "insensitive" } }, { tags: { has: term } }] });
  const eventSearch: Prisma.EventWhereInput = options ? { AND: terms.map(eventTerm) } : eventTerm(q);
  const [blocked, moderationExcluded, restrictions] = await Promise.all([
    prisma.block.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] }, select: { blockerId: true, blockedId: true } }),
    moderationExcludedUserIds(),
    activeRestrictionSet(["OPPORTUNITY", "CIRCLE", "EVENT", "STORAGE_OBJECT"]),
  ]);
  const blockedIds = blocked.map((item) => item.blockerId === userId ? item.blockedId : item.blockerId);
  const excludedPeople = [...new Set([userId, ...blockedIds, ...moderationExcluded])];
  const restrictedOpportunities = [...restrictions.ids("OPPORTUNITY")];
  const restrictedCircles = [...restrictions.ids("CIRCLE")];
  const restrictedEvents = [...restrictions.ids("EVENT")];
  const eligibleCreator = { ...publicActorWhere(userId), id: { notIn: [...moderationExcluded] } };
  const [people, opportunities, circles, events, projects] = await Promise.all([
    wants("people") ? prisma.user.findMany({
      where: {
        id: ids("people", excludedPeople), ...discoverableUserWhere(userId),
        preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } },
        ...(options ? { AND: terms.map((term): Prisma.UserWhereInput => ({ OR: [
          { AND: [publicField("name"), { profile: { is: { OR: [{ firstName: { contains: term, mode: "insensitive" } }, { lastName: { contains: term, mode: "insensitive" } }] } } }] },
          { AND: [publicField("headline"), { profile: { is: { headline: { contains: term, mode: "insensitive" } } } }] },
          { skills: { some: { visibility: "PUBLIC", skill: { name: { contains: term, mode: "insensitive" } } } } },
          { interests: { some: { visibility: "PUBLIC", interest: { name: { contains: term, mode: "insensitive" } } } } },
          { goals: { some: { visibility: "PUBLIC", status: "ACTIVE", goal: { name: { contains: term, mode: "insensitive" } } } } },
        ] })) } : { OR: [
          { profile: { is: { firstName: { contains: q, mode: "insensitive" } } } },
          { profile: { is: { lastName: { contains: q, mode: "insensitive" } } } },
          { skills: { some: { visibility: "PUBLIC", skill: { name: { contains: q, mode: "insensitive" } } } } },
          { interests: { some: { visibility: "PUBLIC", interest: { name: { contains: q, mode: "insensitive" } } } } },
          { goals: { some: { visibility: "PUBLIC", goal: { name: { contains: q, mode: "insensitive" } } } } },
        ] }),
      },
      select: {
        id: true, profile: true, preference: true, profilePrivacy: true,
        skills: { where: { visibility: "PUBLIC" }, include: { skill: true }, take: 6 },
        interests: { where: { visibility: "PUBLIC" }, include: { interest: true }, take: 6 },
        goals: { where: { visibility: "PUBLIC", status: "ACTIVE" }, include: { goal: true }, take: 6 },
      },
      ...paging, take: options ? limit : Math.min(200, limit * 10),
    }) : [],
    wants("opportunities") ? prisma.opportunity.findMany({ where: { id: ids("opportunities", restrictedOpportunities), status: "OPEN", visibility: "PUBLIC", creator: eligibleCreator, AND: terms.map((term) => ({ OR: [{ title: { contains: term, mode: "insensitive" } }, { description: { contains: term, mode: "insensitive" } }, { skills: { some: { skill: { name: { contains: term, mode: "insensitive" } } } } }] })) }, select: { id: true, title: true, type: true, remote: true, location: true, deadline: true }, ...paging, take: limit }) : [],
    wants("circles") ? prisma.circle.findMany({ where: { id: ids("circles", restrictedCircles), visibility: "PUBLIC", creator: eligibleCreator, AND: terms.map((term) => ({ OR: [{ name: { contains: term, mode: "insensitive" } }, { description: { contains: term, mode: "insensitive" } }, { tags: { has: term } }] })) }, select: { id: true, name: true, description: true, category: true, memberCount: true }, ...paging, take: limit }) : [],
    wants("events") ? prisma.event.findMany({ where: { id: ids("events", restrictedEvents), cancelledAt: null, startsAt: { gte: new Date() }, organizer: eligibleCreator, AND: [eventSearch, { OR: [{ circleId: null }, { circle: { id: { notIn: restrictedCircles }, creator: eligibleCreator, OR: [{ visibility: "PUBLIC" }, { members: { some: { userId, status: "ACTIVE" } } }] } }] }] }, select: { id: true, title: true, startsAt: true, mode: true, location: true }, ...paging, take: limit }) : [],
    wants("projects") ? prisma.project.findMany({ where: { visibility: "PUBLIC", OR: [{ creatorId: null }, { creator: eligibleCreator }], AND: terms.map((term) => ({ OR: [{ title: { contains: term, mode: "insensitive" } }, { description: { contains: term, mode: "insensitive" } }] })) }, select: { id: true, title: true, description: true, status: true }, ...paging, take: limit }) : [],
  ]);
  const normalizedQuery = q.toLowerCase();
  const safePeople = people.flatMap((person) => {
    const privacy = new Map(person.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
    const visible = (field: string) => (privacy.get(field) ?? person.preference?.defaultProfileVisibility ?? "PUBLIC") === "PUBLIC";
    const name = visible("name") ? [person.profile?.firstName, person.profile?.lastName].filter(Boolean).join(" ") : "";
    const graphMatches = [
      ...person.skills.map(({ skill }) => skill.name),
      ...person.interests.map(({ interest }) => interest.name),
      ...person.goals.map(({ goal }) => goal.name),
    ].some((label) => label.toLowerCase().includes(normalizedQuery));
    if (!options && !graphMatches && !name.toLowerCase().includes(normalizedQuery)) return [];
    return [{
      id: person.id,
      name: name || "Kinlume member",
      headline: visible("headline") ? person.profile?.headline : null,
      avatarUrl: visible("avatarUrl")
        && (!person.profile?.avatarStorageObjectId || !restrictions.has("STORAGE_OBJECT", person.profile.avatarStorageObjectId))
        ? person.profile?.avatarUrl
        : null,
      skills: person.skills.map(({ skill }) => skill.name),
    }];
  }).slice(0, limit);
  return { people: safePeople, opportunities, circles, events, projects };
}
