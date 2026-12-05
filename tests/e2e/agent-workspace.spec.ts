import { expect, test, type Page, type Response, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { agentAnswerBlocks } from "../../src/components/nexus/agent-data";

type AgentResult = { response: { answer: string; sources: { type: string; id: string; label: string }[] }; usage: { used: number; limit: number | null; remaining: number | null }; scope: string };
type Proposal = { objective: string; proposalId: string; expiresAt: string; candidates: { role: string; roleFit: number | null; candidate: { id: string; name: string } | null }[]; usage: { used: number; remaining: number | null } };
const widths = [1440, 768, 390, 320];
function normalizedAnswer(answer: string) {
  return agentAnswerBlocks(answer).flatMap((block) => block.type === "list" ? block.items : [block.text]).join("")
    .replace(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g, (_match, strong: string | undefined, code: string | undefined) => strong ?? code ?? "")
    .replace(/\s+/g, "");
}
const responseFor = (page: Page, path: string, method: string) => page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `AI workspace request returned HTTP ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}
async function appearance(page: Page, theme: "light" | "dark") {
  await selectApplicationTheme(page, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}
async function geometry(page: Page, root: string) {
  await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(0, 0);
  await expect.poll(() => page.locator(root).evaluate((element) => element.getAnimations({ subtree: true }).filter((item) => item.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(page.locator(root)); await expectNonOverlappingControls(page.locator(root)); await expectAccessibleSmoke(page);
}
async function fixture(page: Page, testInfo: TestInfo, prisma: PrismaClient, ownedIds: string[]) {
  const { hash } = await import("bcryptjs");
  const marker = crypto.randomUUID().slice(0, 8); const password = "WorkspaceJourney123!";
  const passwordHash = await hash(password, 12); const legal = await currentLegalAcceptanceData(prisma);
  const skills = await prisma.skill.findMany({ where: { name: { in: ["React", "TypeScript"] } }, select: { id: true } });
  if (skills.length < 2) throw new Error("Guarded AI workspace fixtures require seeded React and TypeScript skills");
  const accounts = ["Planner", "Builder"].map((name) => ({ name: `Workspace${name}${marker}`, email: `agent-workspace-${name.toLowerCase()}-${marker}@nexus.test` }));
  for (const [index, account] of accounts.entries()) {
    const user = await prisma.user.create({ data: {
      email: account.email, passwordHash, referralCode: `AW-${marker}-${index}`, ...legal,
      status: "ACTIVE", planCode: "FREE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: "VISIBLE",
      profile: { create: { firstName: account.name, lastName: "Tester", headline: index ? "React and TypeScript engineer building useful interfaces" : "Product builder exploring useful learning tools", availability: "Weekday evenings" } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", relationshipTypes: ["COLLABORATION"], communicationModes: ["TEXT"], messagingPermission: "REQUESTS", remoteOkay: true } },
      notificationSetting: { create: {} },
      ...(index ? { skills: { create: skills.map(({ id }) => ({ skillId: id, visibility: "PUBLIC" as const })) } } : {}),
    } }); ownedIds.push(user.id);
  }
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, accounts[0]!.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const login = await page.request.post(appUrl("/api/auth/login"), { data: { email: accounts[0]!.email, password }, headers: { origin: APP_ORIGIN, ...headers } });
  expect(login).toBeOK();
  const cookie = login.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="));
  const token = cookie?.value.match(/^nexus_session=([^;]+)/)?.[1]; if (!token) throw new Error("Fixture login did not return a session cookie");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
  expect(await page.request.get(appUrl("/api/auth/session"))).toBeOK();
  return { userId: ownedIds[0]!, candidateId: ownedIds[1]!, candidateName: accounts[1]!.name };
}
async function cleanup(prisma: PrismaClient, ownedIds: string[]) {
  try {
    if (!ownedIds.length) return;
    const constellations = await prisma.constellation.findMany({ where: { creatorId: { in: ownedIds } }, select: { id: true } });
    await prisma.conversation.deleteMany({ where: { constellationId: { in: constellations.map(({ id }) => id) } } });
    await prisma.constellation.deleteMany({ where: { id: { in: constellations.map(({ id }) => id) } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ownedIds } }, { targetUserId: { in: ownedIds } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.aIRequest.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.user.deleteMany({ where: { id: { in: ownedIds } } });
  } finally { await prisma.$disconnect(); }
}
async function diagnose(page: Page, testInfo: TestInfo, stage: string, cause: unknown) {
  await testInfo.attach("agent-workspace-failure", { body: JSON.stringify({ stage, error: cause instanceof Error ? cause.stack ?? cause.message : String(cause) }, null, 2), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("agent-workspace-failure.png"), timeout: 3_000 });
}

test.describe("compact grounded Agent and Human Compiler", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "AI workflows require an opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("AI workflows require exactly the guarded nexus_test database.");
    page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  });

  test("Agent searches authorized records with explicit scopes and usable compact results", async ({ page }, testInfo) => {
    test.setTimeout(150_000); const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const violations = await installCspRecorder(page);
    let stage = "Create isolated actors"; let failed = false;
    try {
      const actor = await fixture(page, testInfo, prisma, ownedIds);
      const prompt = actor.candidateName; stage = "Open a prefilled query without spending usage";
      await page.goto(appUrl(`/agent?prompt=${encodeURIComponent(prompt)}`));
      const input = page.getByRole("textbox", { name: "Ask Kinlume", exact: true }); await expect(input).toHaveValue(prompt);
      expect(await prisma.usageRecord.count({ where: { userId: actor.userId, type: "AI_QUERY" } })).toBe(0);
      stage = "Run an explicit People search";
      await page.getByRole("button", { name: "People", exact: true }).click();
      const queryResponse = responseFor(page, "/api/agent/query", "POST"); await page.getByRole("button", { name: "Send", exact: true }).click();
      const response = await queryResponse; expect(response.request().postDataJSON()).toEqual({ query: prompt, scope: "people" });
      const result = await responseData<AgentResult>(response);
      expect(result.scope).toBe("people"); expect(result.response.sources.length).toBeGreaterThan(0);
      expect(result.response.sources.every(({ type }) => type === "user")).toBe(true);
      expect(result.response.sources.some(({ id }) => id === actor.candidateId)).toBe(true);
      await expect(page.locator(".agent-turns article [data-agent-answer]").first()).toBeVisible();
      await expect.poll(async () => (await page.locator(".agent-turns article [data-agent-answer]").first().textContent())?.replace(/\s+/g, "")).toBe(normalizedAnswer(result.response.answer));
      await expect(page.getByText(`${result.usage.remaining} AI queries left this month`, { exact: true })).toBeVisible();
      if (result.response.sources.length > 4) await page.getByRole("button", { name: `Show all ${result.response.sources.length} sources`, exact: true }).click();
      for (const source of result.response.sources) {
        const link = page.locator(`[data-agent-source="user"][href="/profile/${encodeURIComponent(source.id)}"]`);
        await expect(link).toBeVisible(); await expect(link).toContainText(source.label);
        expect(await prisma.user.count({ where: { id: source.id, status: "ACTIVE" } })).toBe(1);
      }
      expect((await prisma.usageRecord.aggregate({ where: { userId: actor.userId, type: "AI_QUERY" }, _sum: { quantity: true } }))._sum.quantity).toBe(result.usage.used);
      await input.fill(prompt);
      for (const theme of ["light", "dark"] as const) {
        await appearance(page, theme);
        for (const width of widths) {
          stage = `Agent result layout ${theme} ${width}px`; await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(page, ".agent-page"); await expectTextContrast(page.locator(".agent-page h1"));
          const search = page.getByRole("button", { name: "Send", exact: true });
          await expect(search).toBeEnabled(); await expectTextContrast(search);
          const heights = await page.locator("[data-agent-source]").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
          for (const height of heights) expect(height).toBeLessThanOrEqual(160);
          await page.screenshot({ path: testInfo.outputPath(`agent-results-${theme}-${width}.png`) });
        }
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.locator(".agent-turns article").first()).toHaveCSS("animation-name", "none");
      stage = "Copy and reuse a confirmed answer";
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN });
      await page.getByRole("button", { name: "Copy answer", exact: true }).click();
      const copiedText = [result.response.answer, ...result.response.sources.map((source) => `${source.label}: ${appUrl(`/profile/${encodeURIComponent(source.id)}`)}`)].join("\n\n");
      // Windows clipboard round-trips line breaks as CRLF; preserve every other character.
      await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n"))).toBe(copiedText);
      await page.getByRole("button", { name: "Reuse question", exact: true }).click(); await expect(input).toHaveValue(prompt);
      const circles = await apiData<{ circles: { id: string; name: string }[] }>(await page.request.get(appUrl("/api/circles?limit=10")));
      const circle = circles.circles[0]; if (!circle) throw new Error("Guarded seed has no visible Circle for scoped Agent search");
      stage = "Search actual Circles with an explicit scope";
      await page.getByRole("button", { name: "Circles", exact: true }).click(); await input.fill(circle.name);
      const circleResponse = responseFor(page, "/api/agent/query", "POST"); await page.getByRole("button", { name: "Send", exact: true }).click();
      const circleResult = await responseData<AgentResult>(await circleResponse);
      expect(circleResult.scope).toBe("circles"); expect(circleResult.response.sources.length).toBeGreaterThan(0);
      expect(circleResult.response.sources.every(({ type }) => type === "circle")).toBe(true);
      expect(circleResult.response.sources.some(({ id }) => id === circle.id)).toBe(true);
      await expect(page.locator(`[data-agent-source="circle"][href="/circles/${circle.id}"]`)).toBeVisible();
      stage = "Confirm local session reset";
      await page.getByRole("button", { name: "New search", exact: true }).click();
      await page.getByRole("button", { name: "Keep searching", exact: true }).click();
      await expect.poll(async () => (await page.locator(".agent-turns article [data-agent-answer]").first().textContent())?.replace(/\s+/g, "")).toBe(normalizedAnswer(result.response.answer));
      await page.getByRole("button", { name: "New search", exact: true }).click(); await page.getByRole("button", { name: "Clear this session", exact: true }).click();
      await expect(page.locator(".agent-turns article")).toHaveCount(0);
      await expect(input).toBeFocused(); await expect(input).toHaveValue("");
      for (const theme of ["light", "dark"] as const) {
        await appearance(page, theme);
        for (const width of [1440, 390]) {
          stage = `Agent welcome layout ${theme} ${width}px`; await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(page, ".agent-page");
          await expect(page.getByRole("heading", { name: "What would help you move forward?", exact: true })).toBeVisible();
          await page.screenshot({ path: testInfo.outputPath(`agent-welcome-${theme}-${width}.png`) });
        }
      }
      expect((await prisma.usageRecord.aggregate({ where: { userId: actor.userId, type: "AI_QUERY" }, _sum: { quantity: true } }))._sum.quantity).toBe(2);
      expect(errors).toEqual([]); expect(violations).toEqual([]);
    } catch (cause) { failed = true; await diagnose(page, testInfo, stage, cause).catch(() => undefined); throw cause; }
    finally { try { await cleanup(prisma, ownedIds); } catch (cause) { if (!failed) throw cause; } }
  });

  test("Compiler saves a real proposal exactly once without a second compile charge", async ({ page }, testInfo) => {
    test.setTimeout(150_000); const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const violations = await installCspRecorder(page);
    let stage = "Create isolated actors"; let failed = false;
    try {
      const actor = await fixture(page, testInfo, prisma, ownedIds);
      const objective = "Build a React and TypeScript learning product with an accessible prototype and practical teacher feedback.";
      stage = "Open a prefilled objective without compiling";
      await page.goto(appUrl(`/compiler?objective=${encodeURIComponent(objective)}`));
      await expect(page.getByRole("textbox", { name: "Team objective", exact: true })).toHaveValue(objective);
      expect(await prisma.usageRecord.count({ where: { userId: actor.userId, type: "HUMAN_COMPILER" } })).toBe(0);
      stage = "Compile one trusted candidate team";
      const compiling = responseFor(page, "/api/human-compiler", "POST"); await page.getByRole("button", { name: "Compile the team", exact: true }).click();
      const proposal = await responseData<Proposal>(await compiling);
      expect(proposal.proposalId).toMatch(/^[a-f\d-]{36}$/); expect(Date.parse(proposal.expiresAt)).toBeGreaterThan(Date.now());
      const selected = proposal.candidates.flatMap(({ candidate }) => candidate ? [candidate] : []); expect(selected.length).toBeGreaterThan(0);
      await expect(page.locator(".team-role-grid article")).toHaveCount(proposal.candidates.length);
      for (const candidate of selected) {
        await expect(page.locator(".team-role-grid").getByRole("link", { name: `View ${candidate.name}'s profile`, exact: true })).toHaveAttribute("href", `/profile/${candidate.id}`);
        expect(await prisma.user.count({ where: { id: candidate.id, status: "ACTIVE" } })).toBe(1);
      }
      for (const theme of ["light", "dark"] as const) {
        await appearance(page, theme);
        for (const width of widths) {
          stage = `Compiler layout ${theme} ${width}px`; await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(page, ".compiler-page"); await expectTextContrast(page.locator(".compiler-page h1"));
          const compile = page.getByRole("button", { name: "Compile the team", exact: true });
          await expect(compile).toBeEnabled(); await expectTextContrast(compile);
          const heights = await page.locator(".team-role-grid article").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
          for (const height of heights) expect(height).toBeLessThanOrEqual(width < 640 ? 460 : 360);
          await page.screenshot({ path: testInfo.outputPath(`compiler-proposal-${theme}-${width}.png`) });
        }
      }
      await page.emulateMedia({ reducedMotion: "reduce" }); await geometry(page, ".compiler-page");
      await expect(page.locator(".compiler-result")).toHaveCSS("animation-name", "none");
      stage = "Persist the exact trusted proposal";
      const saving = responseFor(page, "/api/constellations", "POST"); await page.getByRole("button", { name: "Create Constellation", exact: true }).click();
      const saveResponse = await saving;
      expect(saveResponse.request().postDataJSON()).toMatchObject({ objective: proposal.objective, proposalId: proposal.proposalId, candidateIds: selected.map(({ id }) => id), visibility: "CONNECTIONS_ONLY", save: true });
      const saved = (await responseData<{ constellation: { id: string } }>(saveResponse)).constellation;
      await expect(page.getByRole("link", { name: "View constellation", exact: true })).toHaveAttribute("href", `/constellations/${saved.id}`);
      expect(await prisma.constellation.count({ where: { creatorId: actor.userId } })).toBe(1);
      expect((await prisma.usageRecord.aggregate({ where: { userId: actor.userId, type: "HUMAN_COMPILER" }, _sum: { quantity: true } }))._sum.quantity).toBe(1);
      const members = await prisma.constellationMember.findMany({ where: { constellationId: saved.id } });
      expect(members.map(({ userId }) => userId).sort()).toEqual(selected.map(({ id }) => id).sort());
      expect(members.every(({ status }) => status === "PROPOSED")).toBe(true);
      expect(await prisma.notification.count({ where: { actorId: actor.userId, type: "CONSTELLATION_INVITE" } })).toBe(0);
      stage = "Open the real saved constellation";
      await page.getByRole("link", { name: "View constellation", exact: true }).click(); await expect(page).toHaveURL(new RegExp(`/constellations/${saved.id}$`));
      await expect(page.getByRole("heading", { name: proposal.objective, level: 1, exact: true })).toBeVisible();
      expect(errors).toEqual([]); expect(violations).toEqual([]);
    } catch (cause) { failed = true; await diagnose(page, testInfo, stage, cause).catch(() => undefined); throw cause; }
    finally { try { await cleanup(prisma, ownedIds); } catch (cause) { if (!failed) throw cause; } }
  });
});
