import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvConfig } from "@next/env";
import type { PrismaClient, Prisma, RelationshipType } from "@prisma/client";
import { hashPassword } from "../src/lib/auth/password";
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "../src/lib/legal/catalog";

export const NETWORK_DEMO_COUNT = 500;
export const NETWORK_DEMO_MARKER = "nexion-network-demo-v1";
const DOMAIN = "nexion-demo.invalid";
type Blueprint = Readonly<{
  role: string; skills: readonly string[]; needs: readonly string[]; offers: readonly string[];
  focus: string; interests: readonly string[]; goal: string; relationships: readonly RelationshipType[];
}>;

const buildGoal = "Launch an accessible learning product";
const learnGoal = "Build a first practical web project";
const friendshipGoal = "Build supportive platonic friendships";
const blueprints: readonly Blueprint[] = [
  { role: "Backend engineer", skills: ["Backend architecture", "TypeScript", "PostgreSQL", "Node.js", "API design", "Distributed systems", "Database indexing"], needs: ["Product design", "User research"], offers: ["Backend architecture", "Code review"], focus: "building a reliable backend for a peer-learning platform", interests: ["Education technology", "Open-source software", "Community learning"], goal: buildGoal, relationships: ["COLLABORATION", "ENTREPRENEURSHIP", "LEARNING"] },
  { role: "Product designer", skills: ["Product design", "User research", "Figma", "Interaction design", "Accessibility audits", "Design systems", "Prototyping"], needs: ["Backend architecture", "Code review"], offers: ["Product design", "User research"], focus: "designing an accessible peer-learning platform with an engineering partner", interests: ["Education technology", "Open-source software", "Community learning"], goal: buildGoal, relationships: ["COLLABORATION", "ENTREPRENEURSHIP", "LEARNING"] },
  { role: "Adult career-change learner", skills: ["Learning accountability", "HTML", "CSS", "Git basics", "Technical note-taking", "Spreadsheet modelling", "Study planning"], needs: ["Mentoring", "Code review"], offers: ["Learning accountability", "User feedback"], focus: "learning web development through a small community-library project", interests: ["Community learning", "Open-source software", "Career transitions"], goal: learnGoal, relationships: ["LEARNING", "MENTORSHIP", "FRIENDSHIP"] },
  { role: "Engineering mentor", skills: ["Mentoring", "Code review", "Engineering leadership", "Career coaching", "Pair programming", "Interview coaching", "Technical teaching"], needs: ["Learning accountability", "User feedback"], offers: ["Mentoring", "Code review"], focus: "mentoring adult learners through their first practical web projects", interests: ["Community learning", "Open-source software", "Career transitions"], goal: learnGoal, relationships: ["LEARNING", "MENTORSHIP", "FRIENDSHIP"] },
  { role: "Early-stage founder", skills: ["Customer discovery", "Business modelling", "Pitch preparation", "Product strategy", "Market sizing", "Founder interviews", "Experiment design"], needs: ["Product design", "Backend architecture"], offers: ["Customer discovery", "Product strategy"], focus: "validating an affordable skills-exchange startup before building it", interests: ["Education technology", "Entrepreneurship", "Community learning"], goal: buildGoal, relationships: ["ENTREPRENEURSHIP", "COLLABORATION", "NETWORKING"] },
  { role: "Frontend engineer", skills: ["React", "Next.js", "Web accessibility", "CSS architecture", "Web performance", "Component testing", "Browser debugging"], needs: ["Product design", "Accessibility audits"], offers: ["Frontend development", "Code review"], focus: "building fast accessible interfaces for community tools", interests: ["Open-source software", "Inclusive design", "Education technology"], goal: buildGoal, relationships: ["COLLABORATION", "LEARNING", "NETWORKING"] },
  { role: "Mobile developer", skills: ["React Native", "Flutter", "Android development", "iOS development", "Offline-first design", "Mobile testing", "App accessibility"], needs: ["User research", "Product strategy"], offers: ["Mobile development", "Prototyping"], focus: "prototyping an offline-first study companion for adult learners", interests: ["Education technology", "Inclusive design", "Community learning"], goal: buildGoal, relationships: ["COLLABORATION", "LEARNING", "ENTREPRENEURSHIP"] },
  { role: "Applied AI researcher", skills: ["Python", "Machine learning", "Model evaluation", "Data engineering", "Natural language processing", "Responsible AI", "Experiment tracking"], needs: ["Domain interviews", "User research"], offers: ["Data analysis", "AI evaluation"], focus: "evaluating helpful and reliable AI tools for learning", interests: ["Responsible AI", "Education technology", "Open-source software"], goal: buildGoal, relationships: ["COLLABORATION", "LEARNING", "MENTORSHIP"] },
  { role: "Cloud engineer", skills: ["Kubernetes", "Docker", "Terraform", "Cloud architecture", "Observability", "Incident response", "CI/CD"], needs: ["Customer discovery", "Documentation review"], offers: ["Infrastructure review", "Backend architecture"], focus: "making small open-source applications affordable to operate", interests: ["Open-source software", "Sustainable technology", "Entrepreneurship"], goal: "Keep useful community software affordable", relationships: ["COLLABORATION", "MENTORSHIP", "NETWORKING"] },
  { role: "Security practitioner", skills: ["Threat modelling", "Application security", "Identity management", "Security testing", "Privacy engineering", "Secure code review", "Abuse prevention"], needs: ["User research", "Community feedback"], offers: ["Security review", "Code review"], focus: "helping volunteer teams build safer community services", interests: ["Digital privacy", "Open-source software", "Inclusive design"], goal: "Keep useful community software affordable", relationships: ["COLLABORATION", "MENTORSHIP", "LEARNING"] },
  { role: "Growth marketer", skills: ["Content strategy", "SEO", "Lifecycle marketing", "Campaign analysis", "Copywriting", "Community research", "Conversion experiments"], needs: ["Data analysis", "Visual storytelling"], offers: ["Marketing review", "Customer discovery"], focus: "finding sustainable audience growth for independent educational projects", interests: ["Entrepreneurship", "Community learning", "Storytelling"], goal: "Grow an independent creative project", relationships: ["COLLABORATION", "ENTREPRENEURSHIP", "NETWORKING"] },
  { role: "Independent writer", skills: ["Creative writing", "Editing", "Technical writing", "Interviewing", "Newsletter production", "Narrative structure", "Documentation review"], needs: ["Visual storytelling", "Marketing review"], offers: ["Documentation review", "Copywriting"], focus: "writing practical guides about adults learning new skills", interests: ["Storytelling", "Community learning", "Reading"], goal: "Grow an independent creative project", relationships: ["COLLABORATION", "LEARNING", "FRIENDSHIP"] },
  { role: "Learning designer", skills: ["Curriculum design", "Instructional design", "Workshop facilitation", "Assessment design", "Adult education", "Learning research", "Course production"], needs: ["Frontend development", "AI evaluation"], offers: ["Domain interviews", "Mentoring"], focus: "creating hands-on learning workshops with clear practical outcomes", interests: ["Education technology", "Community learning", "Inclusive design"], goal: learnGoal, relationships: ["LEARNING", "MENTORSHIP", "COLLABORATION"] },
  { role: "Social researcher", skills: ["Qualitative research", "Survey design", "Thematic analysis", "Research ethics", "Usability interviews", "Community mapping", "Research synthesis"], needs: ["Data analysis", "Workshop facilitation"], offers: ["User research", "Domain interviews"], focus: "understanding what makes local learning groups welcoming", interests: ["Community learning", "Inclusive design", "Local volunteering"], goal: friendshipGoal, relationships: ["COLLABORATION", "LEARNING", "LOCAL_ACTIVITY"] },
  { role: "Small-business analyst", skills: ["Financial modelling", "Budget planning", "Bookkeeping", "Unit economics", "Revenue forecasting", "Pricing research", "Cash-flow analysis"], needs: ["Customer discovery", "Frontend development"], offers: ["Budget review", "Business modelling"], focus: "helping small creative teams understand sustainable project budgets", interests: ["Entrepreneurship", "Independent businesses", "Community learning"], goal: "Keep useful community software affordable", relationships: ["ENTREPRENEURSHIP", "MENTORSHIP", "COLLABORATION"] },
  { role: "Sustainability builder", skills: ["Climate research", "Circular design", "Sustainability reporting", "Life-cycle assessment", "Urban gardening", "Repair workshops", "Environmental communication"], needs: ["Mobile development", "Community feedback"], offers: ["Domain interviews", "Workshop facilitation"], focus: "organising a neighbourhood repair-and-reuse skills exchange", interests: ["Sustainable technology", "Local volunteering", "Outdoor activities"], goal: "Start a neighbourhood skills exchange", relationships: ["LOCAL_ACTIVITY", "COLLABORATION", "FRIENDSHIP"] },
  { role: "Independent musician", skills: ["Music production", "Sound design", "Songwriting", "Audio editing", "Live performance", "Podcast production", "Recording techniques"], needs: ["Visual storytelling", "Marketing review"], offers: ["Audio production", "Creative feedback"], focus: "developing a small collaborative audio storytelling project", interests: ["Music", "Storytelling", "Local creative events"], goal: "Grow an independent creative project", relationships: ["COLLABORATION", "FRIENDSHIP", "LOCAL_ACTIVITY"] },
  { role: "Community organiser", skills: ["Community facilitation", "Event planning", "Volunteer coordination", "Conflict resolution", "Welcoming newcomers", "Peer support", "Community feedback"], needs: ["Workshop facilitation", "Visual storytelling"], offers: ["Community feedback", "Learning accountability"], focus: "creating friendly low-pressure meetups for people new to the city", interests: ["Local volunteering", "Community learning", "Outdoor activities"], goal: friendshipGoal, relationships: ["FRIENDSHIP", "LOCAL_ACTIVITY", "LEARNING"] },
  { role: "Career-returning creative", skills: ["Visual storytelling", "Photography", "Digital illustration", "Portfolio curation", "Image editing", "Creative feedback", "Storyboarding"], needs: ["Career coaching", "Learning accountability"], offers: ["Visual storytelling", "User feedback"], focus: "rebuilding a portfolio and finding supportive creative collaborators", interests: ["Career transitions", "Storytelling", "Local creative events"], goal: "Grow an independent creative project", relationships: ["COLLABORATION", "FRIENDSHIP", "MENTORSHIP"] },
  { role: "Local activity host", skills: ["Walking-group planning", "Board-game facilitation", "Language exchange", "Local history", "Nature journaling", "Inclusive hosting", "Group logistics"], needs: ["Community feedback", "Creative feedback"], offers: ["Learning accountability", "Welcoming newcomers"], focus: "bringing adults together for walks, board games and language practice", interests: ["Outdoor activities", "Board games", "Local creative events"], goal: friendshipGoal, relationships: ["FRIENDSHIP", "LOCAL_ACTIVITY", "LEARNING"] },
];

const firstNames = ["Aarav", "Meera", "Kavin", "Isha", "Nila", "Rohan", "Tara", "Dev", "Anika", "Kabir", "Maya", "Vikram", "Leela", "Arjun", "Sana", "Aditya", "Zoya", "Neel", "Priya", "Ravi", "Amina", "Jonah", "Sofia", "Mateo", "Yuna"];
const lastNames = ["Mitra", "Sen", "Rao", "Das", "Kapoor", "Shah", "Iyer", "Menon", "Bose", "Nair", "Patel", "Sethi", "Roy", "Bhat", "Khan", "Kumar", "Reed", "Costa", "Park", "Chen"];
const cities = [
  { city: "Bengaluru", region: "Karnataka", country: "India", countryCode: "IN", timezone: "Asia/Kolkata" },
  { city: "Chennai", region: "Tamil Nadu", country: "India", countryCode: "IN", timezone: "Asia/Kolkata" },
  { city: "Pune", region: "Maharashtra", country: "India", countryCode: "IN", timezone: "Asia/Kolkata" },
  { city: "Hyderabad", region: "Telangana", country: "India", countryCode: "IN", timezone: "Asia/Kolkata" },
  { city: "Singapore", region: "Singapore", country: "Singapore", countryCode: "SG", timezone: "Asia/Singapore" },
  { city: "London", region: "England", country: "United Kingdom", countryCode: "GB", timezone: "Europe/London" },
  { city: "Toronto", region: "Ontario", country: "Canada", countryCode: "CA", timezone: "America/Toronto" },
  { city: "Berlin", region: "Berlin", country: "Germany", countryCode: "DE", timezone: "Europe/Berlin" },
] as const;
const loginAliases = ["demo-engineer", "demo-designer", "demo-learner", "demo-mentor"] as const;

export function demoSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function generateNetworkDemo() {
  return Array.from({ length: NETWORK_DEMO_COUNT }, (_, index) => {
    const originalBlueprint = blueprints[index % blueprints.length]!;
    const blueprint: Blueprint = index % 10 === 7 ? {
      ...originalBlueprint, relationships: [...new Set([...originalBlueprint.relationships, "FRIENDSHIP" as const])],
    } : originalBlueprint;
    const ordinal = String(index + 1).padStart(3, "0");
    const alias = loginAliases[index] ?? `member-${ordinal}`;
    const group = Math.floor(index / blueprints.length);
    const firstName = firstNames[(group + index % blueprints.length) % firstNames.length]!;
    const lastName = lastNames[index % lastNames.length]!;
    const personalContext = index % 10 === 7
      ? "Fictional self-described situation: rebuilding a social circle after a breakup and seeking platonic friendships through shared hobbies."
      : index % 10 === 8
        ? "Fictional self-described situation: returning to work after a career break and seeking encouraging collaborators."
        : "Interested in thoughtful conversations and meeting people outside a familiar network.";
    return {
      id: `${NETWORK_DEMO_MARKER}-${ordinal}`, email: `${alias}@${DOMAIN}`, referralCode: `NXDEMO500V1-${ordinal}`,
      alias, loginEnabled: index < 4, firstName, lastName, blueprint,
      location: cities[index < 4 ? 0 : group % cities.length]!,
      ageRange: (index % 5 === 0 ? "AGE_35_44" : index % 5 === 1 ? "AGE_45_54" : "AGE_25_34") as "AGE_25_34" | "AGE_35_44" | "AGE_45_54",
      headline: `[Demo] ${blueprint.role}`,
      bio: `Fictional demo profile for Kinlume testing; not a real person. ${firstName} is ${blueprint.focus}. ${personalContext}`,
      goals: [...new Set([blueprint.goal, index % 10 === 7 ? friendshipGoal : "Meet thoughtful collaborators"])],
      interests: [...blueprint.interests], skills: [...blueprint.skills], needs: [...blueprint.needs], offers: [...blueprint.offers],
    };
  });
}
export type NetworkDemoPerson = ReturnType<typeof generateNetworkDemo>[number];

export function assertNetworkDemoTarget(args: readonly string[], environment: Readonly<Record<string, string | undefined>>) {
  if (args.filter((argument) => argument === "--confirm-demo-users").length !== 1
    || args.some((argument) => !["--confirm-demo-users", "--test-database"].includes(argument))
    || args.filter((argument) => argument === "--test-database").length > 1) {
    throw new Error("Usage: seed-network-demo --confirm-demo-users [--test-database]");
  }
  const testing = args.includes("--test-database");
  if (environment.NODE_ENV !== (testing ? "test" : "development")) throw new Error("Demo users require the matching explicit development or test NODE_ENV");
  let url: URL;
  try { url = new URL(environment.DATABASE_URL ?? ""); } catch { throw new Error("Demo database configuration is invalid"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname)
    || url.port !== "55432" || url.pathname !== (testing ? "/nexus_test" : "/nexus") || decodeURIComponent(url.username) !== "nexus") {
    throw new Error("Refusing demo users outside the approved repo-local database");
  }
  return { testing, database: testing ? "nexus_test" as const : "nexus" as const };
}

export function selectMissingNetworkPeople(people: readonly NetworkDemoPerson[], existing: readonly { id: string; email: string; referralCode: string }[]) {
  for (const row of existing) {
    const expected = people.find((person) => person.id === row.id);
    if (!expected || expected.email !== row.email || expected.referralCode !== row.referralCode) {
      throw new Error("A demo identifier collides with an existing account; no accounts were changed");
    }
  }
  const present = new Set(existing.map((row) => row.id));
  return people.filter((person) => !present.has(person.id));
}

type CatalogRow = { slug: string; name: string; category: string };
async function catalog(
  names: readonly string[], category: string,
  create: (rows: CatalogRow[]) => Promise<unknown>,
  read: (slugs: string[]) => Promise<{ id: string; slug: string; name: string }[]>,
) {
  const rows = [...new Set(names)].map((name) => ({ slug: demoSlug(name), name, category }));
  await create(rows);
  const persisted = await read(rows.map((row) => row.slug));
  if (persisted.length !== rows.length || persisted.some((row) => demoSlug(row.name) !== row.slug)) throw new Error("Existing graph taxonomy conflicts with the demo catalog");
  return new Map(persisted.map((row) => [row.slug, row.id]));
}
function idFor(rows: ReadonlyMap<string, string>, label: string) {
  const id = rows.get(demoSlug(label));
  if (!id) throw new Error("Demo graph taxonomy is incomplete");
  return id;
}

export async function seedNetworkDemo(prisma: PrismaClient) {
  const people = generateNetworkDemo();
  const logins = await Promise.all(people.filter((person) => person.loginEnabled).map(async (person) => {
    const password = `Nx!7${randomBytes(21).toString("base64url")}`;
    return { userId: person.id, username: `${person.firstName} ${person.lastName}`, email: person.email, password, hash: await hashPassword(password) };
  }));
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    // Prisma cannot deserialize PostgreSQL's void return type. Keep the
    // transaction-scoped lock while projecting a supported boolean column.
    await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT true AS "locked" FROM pg_advisory_xact_lock(6842058732::bigint)`;
    const existing = await tx.user.findMany({ where: { OR: [
      { id: { in: people.map((person) => person.id) } },
      { email: { in: people.map((person) => person.email) } },
      { referralCode: { in: people.map((person) => person.referralCode) } },
    ] }, select: { id: true, email: true, referralCode: true } });
    const missing = selectMissingNetworkPeople(people, existing);
    if (!missing.length) return { created: 0, existing: existing.length, total: NETWORK_DEMO_COUNT, credentials: [] };
    const free = await tx.plan.findUnique({ where: { code: "FREE" }, select: { id: true, active: true } });
    if (!free?.active) throw new Error("The active Free plan is missing; run application migrations first");
    const documents = await tx.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) } });
    if (documents.length !== 2 || documents.some((document) => !hasCurrentLegalDocumentIdentity(document))) throw new Error("The current legal catalog must match before adding demo accounts");
    const field = (key: "skills" | "goals" | "interests" | "needs" | "offers") => missing.flatMap((person) => person[key]);
    const selection = { id: true, slug: true, name: true } as const;
    const skills = await catalog(field("skills"), "Skills", (data) => tx.skill.createMany({ data, skipDuplicates: true }), (slugs) => tx.skill.findMany({ where: { slug: { in: slugs } }, select: selection }));
    const goals = await catalog(field("goals"), "Goals", (data) => tx.goal.createMany({ data, skipDuplicates: true }), (slugs) => tx.goal.findMany({ where: { slug: { in: slugs } }, select: selection }));
    const interests = await catalog(field("interests"), "Interests", (data) => tx.interest.createMany({ data, skipDuplicates: true }), (slugs) => tx.interest.findMany({ where: { slug: { in: slugs } }, select: selection }));
    const needs = await catalog(field("needs"), "Collaboration", (data) => tx.need.createMany({ data, skipDuplicates: true }), (slugs) => tx.need.findMany({ where: { slug: { in: slugs } }, select: selection }));
    const offers = await catalog(field("offers"), "Collaboration", (data) => tx.offer.createMany({ data, skipDuplicates: true }), (slugs) => tx.offer.findMany({ where: { slug: { in: slugs } }, select: selection }));
    const relationshipTypes = [...new Set(missing.flatMap((person) => person.blueprint.relationships))];
    await tx.intent.createMany({ data: relationshipTypes.map((relationshipType) => ({ slug: `demo-network-${relationshipType.toLowerCase()}`, name: relationshipType.toLowerCase().replaceAll("_", " "), relationshipType })), skipDuplicates: true });
    const intents = await tx.intent.findMany({ where: { slug: { in: relationshipTypes.map((type) => `demo-network-${type.toLowerCase()}`) } }, select: { id: true, relationshipType: true } });
    await tx.language.createMany({ data: [{ code: "en", name: "English" }], skipDuplicates: true });
    const language = await tx.language.findUniqueOrThrow({ where: { code: "en" }, select: { id: true } });
    await tx.location.createMany({ data: [...cities], skipDuplicates: true });
    const locations = await tx.location.findMany({ where: { OR: cities.map(({ city, region, countryCode }) => ({ city, region, countryCode })) } });

    await tx.user.createMany({ data: missing.map((person): Prisma.UserCreateManyInput => ({
      id: person.id, email: person.email, referralCode: person.referralCode, passwordHash: logins.find((login) => login.userId === person.id)?.hash ?? null,
      role: "USER", status: "ACTIVE", emailVerifiedAt: now, adultEligibilityConfirmedAt: now,
      onboardingCompleted: true, onboardingCompletedAt: now, discoverable: true, discoveryMode: "VISIBLE", planCode: "FREE", planId: free.id,
    })) });
    await tx.profile.createMany({ data: missing.map((person) => ({
      userId: person.id, firstName: person.firstName, lastName: person.lastName, headline: person.headline, bio: person.bio,
      ageRange: person.ageRange, ...person.location, radiusBucket: "city only", languages: ["English"],
      currentFocus: person.blueprint.focus, currentBuilding: person.blueprint.focus,
      currentLearning: person.needs[0], currentExploring: person.interests[0], availability: "Weekday evenings", profileCompletion: 85,
    })) });
    await tx.userPreference.createMany({ data: missing.map((person) => ({
      userId: person.id, relationshipTypes: [...person.blueprint.relationships], communicationModes: ["TEXT", "VIDEO", "ONLINE"],
      remoteOkay: true, inPersonOkay: true, defaultProfileVisibility: "PUBLIC", defaultGoalVisibility: "PUBLIC", defaultNeedVisibility: "PUBLIC", locationVisibility: "PUBLIC",
    })) });
    await tx.notificationSetting.createMany({ data: missing.map(({ id }) => ({ userId: id, emailEnabled: false, pushEnabled: false })) });
    await tx.notificationPreferenceState.createMany({ data: missing.map(({ id }) => ({ userId: id, globalEmailUnsubscribedAt: now })) });
    await tx.profileFieldPrivacy.createMany({ data: missing.map(({ id }) => ({ userId: id, field: "ageRange", visibility: "MATCHING_ONLY" })) });
    await tx.userSkill.createMany({ data: missing.flatMap((person) => person.skills.map((name, index): Prisma.UserSkillCreateManyInput => ({
      userId: person.id, skillId: idFor(skills, name), verified: false, visibility: "PUBLIC",
      proficiency: person.blueprint.role.includes("learner") ? "BEGINNER" : index < 2 ? "ADVANCED" : "INTERMEDIATE",
    }))) });
    await tx.userGoal.createMany({ data: missing.flatMap((person) => person.goals.map((name) => ({ userId: person.id, goalId: idFor(goals, name), description: person.blueprint.focus, horizon: "this quarter", priority: 4, visibility: "PUBLIC" as const }))) });
    await tx.userInterest.createMany({ data: missing.flatMap((person) => person.interests.map((name) => ({ userId: person.id, interestId: idFor(interests, name), strength: 4, visibility: "PUBLIC" as const }))) });
    await tx.userNeed.createMany({ data: missing.flatMap((person) => person.needs.map((name) => ({ userId: person.id, needId: idFor(needs, name), description: `Looking for a focused conversation about ${name.toLowerCase()}.`, timeframe: "Next month", visibility: "PUBLIC" as const }))) });
    await tx.userOffer.createMany({ data: missing.flatMap((person) => person.offers.map((name) => ({ userId: person.id, offerId: idFor(offers, name), description: `Can help with ${name.toLowerCase()} in a small practical collaboration.`, availability: "One conversation each week", visibility: "PUBLIC" as const }))) });
    await tx.userIntent.createMany({ data: missing.flatMap((person) => person.blueprint.relationships.map((type) => {
      const intent = intents.find((row) => row.relationshipType === type);
      if (!intent) throw new Error("Demo intents are incomplete");
      return { userId: person.id, intentId: intent.id, priority: 4, visibility: "PUBLIC" as const };
    })) });
    await tx.userLanguage.createMany({ data: missing.map(({ id }) => ({ userId: id, languageId: language.id, proficiency: "ADVANCED", preferred: true })) });
    await tx.userLocation.createMany({ data: missing.map((person) => {
      const location = locations.find((row) => row.city === person.location.city && row.region === person.location.region && row.countryCode === person.location.countryCode);
      if (!location) throw new Error("Demo locations are incomplete");
      return { userId: person.id, locationId: location.id, primary: true, radiusBucket: "city only", visibility: "PUBLIC" as const };
    }) });
    // Fixture acceptances belong only to clearly labelled fictional local users;
    // they are not evidence that any real person accepted the product's terms.
    await tx.legalAcceptance.createMany({ data: missing.flatMap(({ id }) => documents.map((document) => ({ userId: id, documentVersionId: document.id, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 }))) });
    const total = await tx.user.count({ where: { id: { in: people.map((person) => person.id) } } });
    if (total !== NETWORK_DEMO_COUNT) throw new Error("Demo user count did not match; all additions were rolled back");
    const createdIds = new Set(missing.map(({ id }) => id));
    return {
      created: missing.length, existing: existing.length, total,
      credentials: logins.filter((login) => createdIds.has(login.userId)).map(({ username, email, password }) => ({ username, email, password })),
    };
  }, { timeout: 120_000, maxWait: 10_000 });
}

async function main() {
  const args = process.argv.slice(2);
  // Do not initialise a client or load local secrets before explicit confirmation.
  if (!args.includes("--confirm-demo-users")) throw new Error("Explicit --confirm-demo-users is required");
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info: () => undefined, error: () => undefined });
  const target = assertNetworkDemoTarget(args, process.env);
  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const result = await seedNetworkDemo(prisma);
    process.stdout.write(`${JSON.stringify({ database: target.database, ...result }, null, 2)}\n`);
    if (!result.credentials.length) process.stdout.write("Existing demo accounts were preserved; passwords were not reset.\n");
  } finally { await prisma.$disconnect(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    // No Prisma errors, database URLs, or generated passwords are logged on failure.
    process.stderr.write(`Demo users were not added: ${error instanceof Error && /^(Explicit|Usage:|Demo users require|Refusing demo|A demo identifier|The active Free|The current legal|Existing graph|Demo user count)/.test(error.message) ? error.message : "A validation or database operation failed; inspect the configuration without exposing secrets."}\n`);
    process.exitCode = 1;
  });
}
