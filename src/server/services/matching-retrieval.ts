import type { Prisma } from "@prisma/client";
import { matchingSearchTerms, normalizeMatchText } from "@/domain/matching";
import { prisma } from "@/lib/db/prisma";
import { matchingGraphInclude, matchingProfile, type MatchingGraphUser } from "./matching-graph";

const LANE_SIZE = 100;
const FOCUSED_LANE_SIZE = 20;
const MAX_FOCUSED_LANES = 8;
const EXPLORATION_SIZE = 80;
const MATCHING_VISIBILITY = { in: ["PUBLIC", "MATCHING_ONLY"] as ("PUBLIC" | "MATCHING_ONLY")[] };
type LaneKind = "goals" | "needs" | "abilities" | "interests";
export type MatchingRetrievalLane = Readonly<{ key: string; where: Prisma.UserWhereInput; focused: boolean }>;

export function matchingNamesWhere(terms: readonly string[]) {
  return { OR: terms.map((term) => ({ name: { contains: term, mode: "insensitive" as const } })) };
}

function laneWhere(kind: LaneKind, terms: readonly string[], ids: readonly string[] = []): Prisma.UserWhereInput {
  const visibility = MATCHING_VISIBILITY;
  if (kind === "goals") return { goals: { some: { status: "ACTIVE", visibility, OR: [
    ...(ids.length ? [{ goalId: { in: [...ids] } }] : []), ...(terms.length ? [{ goal: matchingNamesWhere(terms) }] : []),
  ] } } };
  if (kind === "needs") return { OR: [
    { skills: { some: { visibility, skill: matchingNamesWhere(terms) } } },
    { offers: { some: { status: "ACTIVE", visibility, offer: matchingNamesWhere(terms) } } },
  ] };
  if (kind === "abilities") return { needs: { some: { status: "ACTIVE", visibility, need: matchingNamesWhere(terms) } } };
  return { interests: { some: { visibility, OR: [
    ...(ids.length ? [{ interestId: { in: [...ids] } }] : []), ...(terms.length ? [{ interest: matchingNamesWhere(terms) }] : []),
  ] } } };
}

function stableOffset(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return hash >>> 0;
}

/** Query recall only. Every result still needs the boundary-aware evidence ranker. */
export function matchingRetrievalLanes(viewer: MatchingGraphUser, day: number): MatchingRetrievalLane[] {
  const profile = matchingProfile(viewer);
  const groups: { kind: LaneKind; values: readonly string[]; ids?: string[] }[] = [
    { kind: "goals", values: profile.goals ?? [], ids: viewer.goals.map(({ goalId }) => goalId) },
    { kind: "needs", values: profile.needs ?? [] },
    { kind: "abilities", values: [...(profile.skills ?? []), ...(profile.offers ?? [])] },
    { kind: "interests", values: profile.interests ?? [], ids: viewer.interests.map(({ interestId }) => interestId) },
  ];
  const lanes: MatchingRetrievalLane[] = [];
  const focusQueues: MatchingRetrievalLane[][] = [];
  for (const { kind, values, ids } of groups) {
    const terms = matchingSearchTerms(values, 18);
    if (!terms.length && !ids?.length) continue;
    lanes.push({ key: kind, where: laneWhere(kind, terms, ids), focused: false });
    // One popular requirement must not crowd a second, more specific need out
    // of the broad pool. Deduplicate equivalent labels before bounded rotation.
    const distinct = [...new Map(values.slice(0, 200).map((value) => [normalizeMatchText(value), value])).values()]
      .filter((value) => matchingSearchTerms([value], 1).length > 0);
    if (distinct.length < 2) continue;
    const start = (stableOffset(`${viewer.id}:${kind}`) + day) % distinct.length;
    focusQueues.push(distinct.map((_, index) => {
      const position = (start + index) % distinct.length;
      return { key: `${kind}:${position}`, where: laneWhere(kind, matchingSearchTerms([distinct[position]!], 18)), focused: true };
    }));
  }
  // Round-robin categories, not all the first category's labels first.
  for (let position = 0, count = 0; count < MAX_FOCUSED_LANES && focusQueues.some((queue) => position < queue.length); position += 1) {
    for (const queue of focusQueues) {
      if (!queue[position]) continue;
      lanes.push(queue[position]!);
      count += 1;
      if (count === MAX_FOCUSED_LANES) break;
    }
  }
  return lanes;
}

async function rotatedPool(where: Prisma.UserWhereInput, size: number, offset: number): Promise<MatchingGraphUser[]> {
  const count = await prisma.user.count({ where });
  if (!count) return [];
  const take = Math.min(size, count);
  const skip = count <= size ? 0 : offset % count;
  const first = await prisma.user.findMany({ where, include: matchingGraphInclude, orderBy: { id: "asc" }, skip, take });
  // A stable sorted window wraps once; even a changing population remains
  // bounded. Final deduplication and persistence-time safety checks still apply.
  if (first.length < take && skip > 0) first.push(...await prisma.user.findMany({
    where, include: matchingGraphInclude, orderBy: { id: "asc" }, take: take - first.length,
  }));
  return first;
}

/** At most 4x100 broad + 8x20 focused + 80 exploration rows before deduplication. */
export async function retrieveMatchingCandidates(viewer: MatchingGraphUser, base: Prisma.UserWhereInput, now = new Date()) {
  const day = Math.floor(now.getTime() / 86_400_000);
  const lanes = matchingRetrievalLanes(viewer, day);
  const pools = await Promise.all(lanes.map((lane) => {
    const where = { AND: [base, lane.where] };
    if (lane.focused) return prisma.user.findMany({
      where, include: matchingGraphInclude, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: FOCUSED_LANE_SIZE,
    });
    // Rotate inside each relevant lane rather than only across the unrelated
    // general population; an old but strongly relevant profile gets a fair turn.
    return rotatedPool(where, LANE_SIZE, stableOffset(`${viewer.id}:${lane.key}`) + day * 37);
  }));
  pools.push(await rotatedPool(base, EXPLORATION_SIZE, stableOffset(viewer.id) + day * 37));
  return [...new Map(pools.flat().map((candidate) => [candidate.id, candidate])).values()];
}
