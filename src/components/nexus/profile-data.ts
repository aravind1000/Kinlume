import { z } from "zod";

const visibility = z.enum(["PUBLIC", "CONNECTIONS_ONLY", "MATCHING_ONLY", "PRIVATE"]);
const text = z.string().nullish().transform((value) => value ?? "");
const graphRow = z.object({
  id: z.string().optional(), visibility: visibility.optional(), description: text,
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"]).optional(),
  proficiency: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"]).optional(),
});
const named = z.object({ name: z.string().min(1), description: text });
const namedGraphRow = graphRow.extend({ goal: named.optional(), skill: named.optional(), interest: named.optional(), need: named.optional(), offer: named.optional() });
const graph = (key: "goal" | "skill" | "interest" | "need" | "offer") => z.array(namedGraphRow).default([]).refine((rows) => rows.every((row) => row[key]), "Missing graph entry").transform((rows) => rows.map((row) => {
  const entity = row[key]!;
  return { id: row.id, name: entity.name, description: row.description || entity.description, visibility: row.visibility, status: row.status, proficiency: row.proficiency };
}));
const ownProfileSchema = z.object({ user: z.object({
  id: z.string().min(1),
  discoverable: z.boolean().optional(), discoveryMode: z.enum(["VISIBLE", "HIDDEN", "OPTED_OUT"]).optional(),
  profile: z.object({
    firstName: z.string().min(1), lastName: text, avatarUrl: text, headline: text, bio: text,
    city: text, country: text, languages: z.array(z.string()).default([]),
    currentFocus: text, currentBuilding: text, currentLearning: text, currentExploring: text,
    availability: text, timezone: text,
  }),
  preference: z.object({ defaultProfileVisibility: visibility.optional(), locationVisibility: visibility.optional() }).nullish(),
  profilePrivacy: z.array(z.object({ field: z.string(), visibility })).default([]),
  goals: graph("goal"), skills: graph("skill"), interests: graph("interest"), needs: graph("need"), offers: graph("offer"),
  projects: z.array(graphRow.extend({ project: z.object({ id: z.string().min(1), title: z.string().min(1), description: text, status: z.string().optional() }) })).default([]).transform((rows) => rows.map((row) => ({ id: row.project.id, name: row.project.title, description: row.description || row.project.description, visibility: row.visibility, status: row.project.status, proficiency: undefined }))),
  reputation: z.array(z.object({ category: z.string().min(1), score: z.number().finite().min(0).max(100), signalCount: z.number().int().nonnegative().default(0) })).default([]),
  journeys: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), description: text, type: z.string().optional(), status: z.string().optional() })).default([]),
}) });

export type OwnProfile = z.infer<typeof ownProfileSchema>["user"];
export type ProfileItem = { id?: string; name: string; description: string; visibility?: z.infer<typeof visibility>; status?: string; proficiency?: string };
export function parseOwnProfile(payload: unknown): OwnProfile | null {
  const parsed = ownProfileSchema.safeParse(payload);
  return parsed.success ? parsed.data.user : null;
}
export function visibilityLabel(value?: string) {
  return ({ PUBLIC: "Public", CONNECTIONS_ONLY: "Connections only", MATCHING_ONLY: "Matching only", PRIVATE: "Private" } as Record<string, string>)[value ?? ""] ?? "Visibility not specified";
}
export function humanLabel(value: string) { return value.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()); }
