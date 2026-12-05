import { readFile } from "node:fs/promises";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { assertNetworkDemoTarget, demoSlug, generateNetworkDemo, NETWORK_DEMO_COUNT, seedNetworkDemo, selectMissingNetworkPeople } from "../../scripts/seed-network-demo";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal/catalog";

vi.mock("@/lib/auth/password", () => ({ hashPassword: vi.fn(async () => "test-only-password-hash") }));

describe("additive fictional network demo", () => {
  const args = ["--confirm-demo-users"];
  const development = { NODE_ENV: "development", DATABASE_URL: "postgresql://nexus:test-only@127.0.0.1:55432/nexus" };

  it("creates exactly 500 deterministic clearly fictional adult identities with four logins", () => {
    const people = generateNetworkDemo();
    expect(people).toEqual(generateNetworkDemo());
    expect(people).toHaveLength(NETWORK_DEMO_COUNT);
    for (const key of ["id", "email", "referralCode"] as const) expect(new Set(people.map((person) => person[key])).size).toBe(500);
    expect(new Set(people.map(({ firstName, lastName }) => `${firstName} ${lastName}`)).size).toBe(500);
    expect(people.filter((person) => person.loginEnabled).map((person) => person.email)).toEqual([
      "demo-engineer@nexion-demo.invalid", "demo-designer@nexion-demo.invalid", "demo-learner@nexion-demo.invalid", "demo-mentor@nexion-demo.invalid",
    ]);
    for (const person of people) {
      expect(person.email).toMatch(/@nexion-demo\.invalid$/);
      expect(person.headline).toMatch(/^\[Demo\]/);
      expect(person.bio).toContain("Fictional demo profile");
      expect(person.ageRange).toMatch(/^AGE_(25_34|35_44|45_54)$/);
      expect(person.skills.length).toBeGreaterThanOrEqual(7);
      expect(person.needs).toHaveLength(2);
      expect(person.offers).toHaveLength(2);
    }
    expect(new Set(people.flatMap((person) => person.skills)).size).toBeGreaterThanOrEqual(100);
    expect(new Set(people.map((person) => person.blueprint.role)).size).toBe(20);
  });

  it("provides complementary engineering/design and learner/mentor needs and offers", () => {
    const [engineer, designer, learner, mentor] = generateNetworkDemo();
    expect(engineer!.needs.every((need) => designer!.offers.includes(need))).toBe(true);
    expect(designer!.needs.every((need) => engineer!.offers.includes(need))).toBe(true);
    expect(learner!.needs.every((need) => mentor!.offers.includes(need))).toBe(true);
    expect(mentor!.needs.every((need) => learner!.offers.includes(need))).toBe(true);
    expect(engineer!.goals).toEqual(designer!.goals);
    expect(learner!.goals).toEqual(mentor!.goals);
  });

  it("labels social rebuilding as fictional self-description rather than a real personal inference", () => {
    const rebuilding = generateNetworkDemo().filter((person) => person.bio.includes("after a breakup"));
    expect(rebuilding.length).toBeGreaterThan(0);
    expect(rebuilding.every((person) => person.bio.includes("Fictional self-described situation") && person.blueprint.relationships.includes("FRIENDSHIP"))).toBe(true);
  });

  it("only authorizes the named development target or separately acknowledged test target", () => {
    expect(assertNetworkDemoTarget(args, development)).toEqual({ testing: false, database: "nexus" });
    expect(assertNetworkDemoTarget([...args, "--test-database"], { NODE_ENV: "test", DATABASE_URL: "postgresql://nexus:test-only@localhost:55432/nexus_test" })).toEqual({ testing: true, database: "nexus_test" });
  });

  it.each([
    { ...development, NODE_ENV: "production" }, { ...development, NODE_ENV: undefined },
    { ...development, DATABASE_URL: "postgresql://nexus:secret@remote.example:55432/nexus" },
    { ...development, DATABASE_URL: "postgresql://nexus:secret@localhost:5432/nexus" },
    { ...development, DATABASE_URL: "postgresql://nexus:secret@localhost:55432/retained_other" },
    { ...development, DATABASE_URL: "postgresql://nexus:secret@localhost:55432/nexus_test" },
    { ...development, DATABASE_URL: "postgresql://postgres:secret@localhost:55432/nexus" },
    { ...development, DATABASE_URL: "not-a-url" },
  ])("refuses an unsafe or mismatched target %# without exposing credentials", (environment) => {
    expect(() => assertNetworkDemoTarget(args, environment)).toThrow();
    try { assertNetworkDemoTarget(args, environment); } catch (error) { expect(String(error)).not.toContain("secret@"); }
  });

  it.each([[], ["--confirm-demo-users", "--delete"], ["--confirm-demo-users", "--confirm-demo-users"], ["--test-database"]].map((arguments_) => ({ arguments_ })))("requires explicit valid flags %#", ({ arguments_ }) => {
    expect(() => assertNetworkDemoTarget(arguments_, development)).toThrow("Usage:");
  });

  it("skips existing fixture identities without resetting them and rejects foreign collisions", () => {
    const people = generateNetworkDemo();
    expect(selectMissingNetworkPeople(people, people.slice(0, 4))).toHaveLength(496);
    expect(selectMissingNetworkPeople(people, people)).toEqual([]);
    expect(() => selectMissingNetworkPeople(people, [{ ...people[0]!, id: "foreign-account" }])).toThrow("collides");
    expect(() => selectMissingNetworkPeople(people, [{ ...people[0]!, email: "real@example.test" }])).toThrow("collides");
  });

  it("normalizes graph labels consistently", () => {
    expect(demoSlug("  Backend Architecture  ")).toBe("backend-architecture");
    expect(demoSlug("CI/CD")).toBe("ci-cd");
  });

  function mockDatabase(existing: ReturnType<typeof generateNetworkDemo> = []) {
    const people = generateNetworkDemo();
    const create = () => vi.fn(async () => ({ count: people.length }));
    const graph = () => {
      let rows: { name: string; slug: string }[] = [];
      return { createMany: vi.fn(async (input: { data: typeof rows }) => { rows = input.data; return { count: rows.length }; }),
        findMany: vi.fn(async () => rows.map((row) => ({ ...row, id: row.slug }))) };
    };
    const tx = {
      $queryRaw: vi.fn<(query: TemplateStringsArray) => Promise<unknown[]>>(async () => []), user: { findMany: vi.fn(async () => existing), createMany: create(), count: vi.fn(async () => 500) },
      plan: { findUnique: vi.fn(async () => ({ id: "free-plan", active: true })) },
      legalDocumentVersion: { findMany: vi.fn(async () => Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({ ...document, id: document.kind, effectiveAt: new Date(document.effectiveAt) }))) },
      skill: graph(), goal: graph(), interest: graph(), need: graph(), offer: graph(),
      intent: { createMany: create(), findMany: vi.fn(async () => [...new Set(people.flatMap((person) => person.blueprint.relationships))].map((relationshipType) => ({ id: relationshipType, relationshipType }))) },
      language: { createMany: create(), findUniqueOrThrow: vi.fn(async () => ({ id: "english" })) },
      location: { createMany: create(), findMany: vi.fn(async () => [...new Map(people.map((person) => [person.location.city, { ...person.location, id: person.location.city }])).values()]) },
      profile: { createMany: create() }, userPreference: { createMany: create() }, notificationSetting: { createMany: create() }, notificationPreferenceState: { createMany: create() },
      profileFieldPrivacy: { createMany: create() }, userSkill: { createMany: create() }, userGoal: { createMany: create() }, userInterest: { createMany: create() },
      userNeed: { createMany: create() }, userOffer: { createMany: create() }, userIntent: { createMany: create() }, userLanguage: { createMany: create() }, userLocation: { createMany: create() },
      legalAcceptance: { createMany: create() },
    };
    const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx));
    return { tx, transaction, prisma: { $transaction: transaction } as unknown as PrismaClient };
  }

  it("acquires a Prisma-readable transaction lock before checking existing users", async () => {
    const { tx, prisma } = mockDatabase();
    await seedNetworkDemo(prisma);
    expect(tx.$queryRaw.mock.calls[0]?.[0].join("")).toBe('SELECT true AS "locked" FROM pg_advisory_xact_lock(6842058732::bigint)');
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findMany.mock.invocationCallOrder[0]!);
  });

  it("writes one additive transaction and returns only four post-commit credentials", async () => {
    const { tx, transaction, prisma } = mockDatabase();
    const result = await seedNetworkDemo(prisma);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ created: 500, existing: 0, total: 500 });
    expect(result.credentials).toHaveLength(4);
    expect(new Set(result.credentials.map(({ password }) => password)).size).toBe(4);
    expect(result.credentials.every(({ password }) => password.length >= 24 && /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password))).toBe(true);
    const users = (tx.user.createMany.mock.calls[0] as unknown as [{ data: PrismaUser[] }])[0].data;
    expect(users.filter((row) => row.passwordHash === null)).toHaveLength(496);
    expect(users.every((row) => row.role === "USER" && row.planCode === "FREE")).toBe(true);
    expect(tx.userSkill.createMany).toHaveBeenCalledTimes(1);
    expect(tx.userNeed.createMany).toHaveBeenCalledTimes(1);
    expect(tx.userOffer.createMany).toHaveBeenCalledTimes(1);
  });

  it("a repeat run does not write, reveal or reset existing accounts", async () => {
    const { tx, prisma } = mockDatabase(generateNetworkDemo());
    await expect(seedNetworkDemo(prisma)).resolves.toEqual({ created: 0, existing: 500, total: 500, credentials: [] });
    expect(tx.user.createMany).not.toHaveBeenCalled();
    expect(tx.profile.createMany).not.toHaveBeenCalled();
    expect(tx.skill.createMany).not.toHaveBeenCalled();
  });

  it("contains no destructive operations, outgoing messages or fabricated reputation", async () => {
    const source = await readFile(new URL("../../scripts/seed-network-demo.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\.(deleteMany|delete|updateMany|update)\s*\(/);
    expect(source).not.toMatch(/tx\.(emailJob|emailDispatch|connection|reputation|reputationSignal|analyticsEvent)\./);
  });
});

type PrismaUser = { passwordHash: string | null; role: string; planCode: string };
