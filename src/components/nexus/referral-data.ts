import { z } from "zod";

export const referralStages = [
  { key: "invited", label: "Invitations" },
  { key: "registered", label: "Registered" },
  { key: "onboarded", label: "Profile complete" },
  { key: "activated", label: "First connection" },
  { key: "rewarded", label: "Rewarded" },
] as const;
const count = z.number().int().nonnegative().safe();
const date = z.string().datetime({ offset: true });
const status = z.enum(["INVITED", "REGISTERED", "ONBOARDED", "ACTIVE", "REWARDED"]);
const activity = z.object({
  id: z.string().min(1).max(200), status, rewardType: z.string().min(1).max(100).nullable(),
  createdAt: date, registeredAt: date.nullable(), onboardedAt: date.nullable(), activatedAt: date.nullable(), rewardedAt: date.nullable(),
});
const overview = z.object({
  code: z.string().regex(/^[a-zA-Z0-9-]{1,32}$/), url: z.string().max(2048), count,
  counts: z.record(status, count),
  milestones: z.object({ invited: count, registered: count, onboarded: count, activated: count, rewarded: count }),
  rewards: z.array(z.object({ type: z.string().min(1).max(100), count })).max(20),
  recentActivity: z.array(activity).max(10),
}).refine((value) => {
  const stages = referralStages.map(({ key }) => value.milestones[key]);
  return stages[0] === value.count && stages.every((entry, index) => index === 0 || entry <= stages[index - 1]!)
    && Object.values(value.counts).reduce((total, entry) => total + entry, 0) === value.count
    && value.recentActivity.length <= value.count
    && new Set(value.recentActivity.map(({ id }) => id)).size === value.recentActivity.length
    && new Set(value.rewards.map(({ type }) => type)).size === value.rewards.length;
});
export type ReferralOverview = z.infer<typeof overview>;
export type ReferralActivity = z.infer<typeof activity>;

export function parseReferralOverview(payload: unknown): ReferralOverview | null {
  const result = overview.safeParse(payload);
  if (!result.success) return null;
  try {
    const url = new URL(result.data.url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.hash || url.pathname !== "/signup" || url.searchParams.get("ref") !== result.data.code || [...url.searchParams].length !== 1) return null;
    return { ...result.data, url: url.toString() };
  } catch { return null; }
}
export function parseReferralInvitation(payload: unknown): boolean {
  return z.object({ referral: z.object({ id: z.string().min(1).max(200), status: z.literal("INVITED") }) }).safeParse(payload).success;
}
export function referralActivitySummary(value: ReferralActivity): { title: string; date: string } {
  if (value.rewardedAt) return { title: "Reward earned", date: value.rewardedAt };
  if (value.activatedAt) return { title: "First connection completed", date: value.activatedAt };
  if (value.onboardedAt) return { title: "Profile completed", date: value.onboardedAt };
  if (value.registeredAt) return { title: "Joined Kinlume", date: value.registeredAt };
  return { title: "Invitation recorded", date: value.createdAt };
}
export function referralRewardLabel(type: string): string {
  switch (type) {
    case "EXTRA_DISCOVERIES": return "Extra daily discoveries";
    case "EXTRA_AI_USAGE": return "Extra AI queries";
    case "PRO_TRIAL": return "Kinlume Pro trial";
    default: return "Product reward";
  }
}
export function formatReferralDate(value: string): string {
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(value));
}
export function parseReferralEmail(value: string): string | null {
  const result = z.string().trim().toLowerCase().max(254).email().safeParse(value);
  return result.success ? result.data : null;
}
