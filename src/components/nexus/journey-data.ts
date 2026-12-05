export type JourneyProgress = { id: string; journeyId?: string; body: string; progress?: number; createdAt: string; updatedAt: string };
export type JourneySummary = {
  id: string; ownerId: string; ownerName: string; ownerInitials: string; ownerAvatarUrl?: string; ownerHeadline: string;
  type: string; title: string; description: string; visibility: string; status: string; completedAt: string | null;
  startedAt: string; updatedAt: string; isOwner: boolean; followers: number; posts: number; following: boolean;
  updates: JourneyProgress[]; postsNextCursor: string | null;
  latestPost?: { body: string; progress?: number; createdAt: string };
};
export const journeyTypes = [["STARTUP", "Startup"], ["LEARNING", "Learning"], ["FITNESS", "Fitness"], ["CREATIVE", "Creative"], ["CAREER", "Career"], ["PROJECT", "Project"], ["OTHER", "Other"]] as const;
export function readJourneyRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function journeyTypeLabel(value: string): string { return journeyTypes.find(([type]) => type === value)?.[1] ?? "Other"; }
export function journeyVisibilityLabel(value: string): string {
  return ({ PUBLIC: "Public", CONNECTIONS_ONLY: "Connections only", MATCHING_ONLY: "Matching only", PRIVATE: "Only you" } as Record<string, string>)[value] ?? "Restricted";
}
export function journeyDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date) : "";
}
function text(value: unknown): string { return typeof value === "string" ? value : ""; }
function count(value: unknown): number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0; }
function progress(value: unknown): number | undefined { return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : undefined; }
export function parseJourneyProgress(raw: unknown): JourneyProgress | null {
  const item = readJourneyRecord(raw);
  if (!item || typeof item.id !== "string" || !item.id || typeof item.sanitizedBody !== "string" || typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))) return null;
  if (item.progress !== undefined && item.progress !== null && progress(item.progress) === undefined) return null;
  if (item.updatedAt !== undefined && (typeof item.updatedAt !== "string" || !Number.isFinite(Date.parse(item.updatedAt)))) return null;
  if (item.journeyId !== undefined && (typeof item.journeyId !== "string" || !item.journeyId)) return null;
  return { id: item.id, journeyId: typeof item.journeyId === "string" ? item.journeyId : undefined, body: item.sanitizedBody, progress: progress(item.progress), createdAt: item.createdAt, updatedAt: text(item.updatedAt) || item.createdAt };
}
export function adaptJourney(raw: unknown): JourneySummary | null {
  const item = readJourneyRecord(raw); const user = readJourneyRecord(item?.user);
  if (!item || typeof item.id !== "string" || !item.id || typeof item.title !== "string" || typeof user?.id !== "string" || !user.id) return null;
  const profile = readJourneyRecord(user.profile);
  const name = [text(profile?.firstName), text(profile?.lastName)].filter(Boolean).join(" ").trim() || "Kinlume member";
  const counts = readJourneyRecord(item._count); const postRows = Array.isArray(item.posts) ? item.posts : [];
  const first = readJourneyRecord(postRows[0]);
  const updates = postRows.flatMap((row) => { const parsed = parseJourneyProgress(row); return parsed ? [parsed] : []; });
  return {
    id: item.id, ownerId: user.id, ownerName: name, ownerInitials: name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase(),
    ownerAvatarUrl: text(profile?.avatarUrl) || undefined, ownerHeadline: text(profile?.headline),
    type: text(item.type) || "OTHER", title: item.title, description: text(item.description), visibility: text(item.visibility) || "PRIVATE",
    status: text(item.status) || "ACTIVE", completedAt: text(item.completedAt) || null, startedAt: text(item.startedAt), updatedAt: text(item.updatedAt),
    isOwner: item.isOwner === true, followers: count(counts?.followers), posts: count(counts?.posts), following: Array.isArray(item.followers) && item.followers.length > 0,
    updates, postsNextCursor: typeof item.postsNextCursor === "string" && item.postsNextCursor ? item.postsNextCursor : null,
    latestPost: first && typeof first.sanitizedBody === "string" ? { body: first.sanitizedBody, progress: progress(first.progress), createdAt: text(first.createdAt) } : undefined,
  };
}
// Own-profile previews do not include IDs for each progress update.
export function adaptJourneys(payload: unknown): JourneySummary[] {
  const root = readJourneyRecord(payload);
  return Array.isArray(root?.journeys) ? root.journeys.flatMap((raw) => { const journey = adaptJourney(raw); return journey ? [journey] : []; }) : [];
}
export function parseJourneyPage(payload: unknown): { items: JourneySummary[]; nextCursor: string | null } {
  const root = readJourneyRecord(payload);
  if (!root || !Array.isArray(root.journeys) || !(root.nextCursor === null || typeof root.nextCursor === "string")) throw new Error("Journeys returned an unexpected response. Please try again.");
  const items = adaptJourneys(root);
  if (items.length !== root.journeys.length) throw new Error("Some journeys could not be loaded. Please try again.");
  return { items, nextCursor: typeof root.nextCursor === "string" && root.nextCursor ? root.nextCursor : null };
}
