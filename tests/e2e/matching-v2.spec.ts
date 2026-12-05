import { expect, test, type Page } from "@playwright/test";
import { APP_ORIGIN, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { currentLegalAcceptanceData } from "./support/legal-fixture";

type MatchRecord = { id: string; score: number; algorithmVersion: string; candidate: { id: string } };
type CompilerProposal = {
  objective: string;
  proposalId: string;
  candidates: Array<{ role: string; roleFit: number | null; candidate: { id: string } | null }>;
};

test("v2 matches preserve request states and compiler saves the grounded proposal without a second charge", async ({ page, browser }, testInfo) => {
  test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1" || testInfo.project.name !== "chromium", "Mutates only disposable loopback nexus_test fixtures.");
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error("NEXUS_TEST_DATABASE_URL is required for the matching-v2 journey.");
  const database = new URL(databaseUrl);
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  if (!loopback.includes(database.hostname) || database.pathname !== "/nexus_test" || !loopback.includes(new URL(APP_ORIGIN).hostname)) {
    throw new Error("Matching-v2 mutations require a loopback application and disposable nexus_test database.");
  }
  const { PrismaClient } = await import("@prisma/client");
  const { hash } = await import("bcryptjs");
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  const recipientContext = await browser.newContext();
  const recipientPage = await recipientContext.newPage();
  recipientPage.setDefaultTimeout(15_000);
  const marker = crypto.randomUUID().slice(0, 8);
  const password = "MatchingJourney123!";
  const userIds: string[] = [];
  const skillIds: string[] = [];
  const needIds: string[] = [];
  const offerIds: string[] = [];
  let goalId = "";
  const hiddenGoal = `Confidential collaboration goal ${marker}`;
  const pageErrors: string[] = [];
  for (const target of [page, recipientPage]) target.on("pageerror", (error) => pageErrors.push(error.message));

  async function signIn(target: Page, email: string) {
    const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, email), APP_ORIGIN);
    await target.context().setExtraHTTPHeaders(headers);
    await target.goto(appUrl("/login"));
    const response = await target.request.post(appUrl("/api/auth/login"), {
      data: { email, password }, headers: { origin: APP_ORIGIN, ...headers },
    });
    expect(response).toBeOK();
    const header = response.headersArray().find((item) => item.name.toLowerCase() === "set-cookie" && item.value.startsWith("nexus_session="));
    const token = header?.value.match(/^nexus_session=([^;]+)/)?.[1];
    expect(token).toBeTruthy();
    await target.context().addCookies([{ name: "nexus_session", value: token!, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: new URL(APP_ORIGIN).protocol === "https:" }]);
    expect(await target.request.get(appUrl("/api/auth/session"))).toBeOK();
  }

  async function compilerUsage(userId: string) {
    const records = await prisma.usageRecord.findMany({ where: { userId, type: "HUMAN_COMPILER" }, select: { quantity: true } });
    return records.reduce((total, record) => total + record.quantity, 0);
  }

  try {
    const passwordHash = await hash(password, 12);
    const legalAcceptance = await currentLegalAcceptanceData(prisma);
    const sharedGoal = await prisma.goal.create({ data: { slug: `matching-v2-goal-${marker}`, name: hiddenGoal, category: "Test" } });
    goalId = sharedGoal.id;
    for (const [index, name] of ["TypeScript", "React"].entries()) {
      const [skill, need, offer] = await Promise.all([
        prisma.skill.create({ data: { slug: `matching-v2-skill-${marker}-${index}`, name, category: "Test" } }),
        prisma.need.create({ data: { slug: `matching-v2-need-${marker}-${index}`, name, category: "Test" } }),
        prisma.offer.create({ data: { slug: `matching-v2-offer-${marker}-${index}`, name, category: "Test" } }),
      ]);
      skillIds.push(skill.id); needIds.push(need.id); offerIds.push(offer.id);
    }
    const accounts = ["Planner", "Builder"].map((name) => ({ name, email: `matching-v2-${name.toLowerCase()}-${marker}@nexus.test` }));
    for (const [index, account] of accounts.entries()) {
      const user = await prisma.user.create({ data: {
        email: account.email, passwordHash, referralCode: `MV2-${marker}-${index}`, status: "ACTIVE", planCode: "FREE",
        ...legalAcceptance,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: "VISIBLE",
        profile: { create: { firstName: account.name, lastName: marker, headline: "Building a thoughtful collaboration", availability: "Weekday evenings" } },
        preference: { create: { defaultProfileVisibility: "PUBLIC", relationshipTypes: ["COLLABORATION"], communicationModes: ["TEXT"], messagingPermission: "REQUESTS", remoteOkay: true } },
        notificationSetting: { create: {} },
        goals: { create: { goalId, status: "ACTIVE", visibility: "MATCHING_ONLY" } },
        skills: { create: { skillId: skillIds[index]!, visibility: "PUBLIC" } },
        needs: { create: { needId: needIds[1 - index]!, status: "ACTIVE", visibility: "MATCHING_ONLY" } },
        offers: { create: { offerId: offerIds[index]!, status: "ACTIVE", visibility: "PUBLIC" } },
      } });
      userIds.push(user.id);
    }
    await signIn(page, accounts[0]!.email);
    await signIn(recipientPage, accounts[1]!.email);

    const discovery = await page.request.get(appUrl("/api/matches?limit=20"));
    expect(discovery).toBeOK();
    const discoveryPayload = await discovery.json() as { data: { matches: MatchRecord[] } };
    expect(JSON.stringify(discoveryPayload)).not.toContain(hiddenGoal);
    const match = discoveryPayload.data.matches.find(({ candidate }) => candidate.id === userIds[1]);
    expect(match, "The reciprocal private-goal fixture should generate a real v2 recommendation").toBeDefined();
    expect(match!.algorithmVersion).toBe("deterministic-v4");
    await page.goto(appUrl(`/matches/${match!.id}`));
    await expect(page.getByText(`${match!.score}/100 compatibility index`, { exact: true })).toBeVisible();
    await expect(page.getByText(/^deterministic-v4 ·/)).toBeVisible();
    await expect(page.getByText(/A compatibility index, not a success probability/)).toBeVisible();
    expect(await page.locator("main").innerText()).not.toContain(hiddenGoal);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("matching-v2-mobile-detail.png"), fullPage: true, animations: "disabled" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
    await page.getByLabel("Your reason", { exact: true }).fill("Your React delivery skills complement my TypeScript work. Could we explore a small planning app together?");
    const sentResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/matches/${match!.id}/accept` && response.request().method() === "POST");
    await page.getByRole("button", { name: "Connect with context", exact: true }).click();
    expect((await sentResponse).ok()).toBe(true);
    await expect(page.getByRole("link", { name: "View sent requests", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("link", { name: "View sent requests", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect with context", exact: true })).toHaveCount(0);

    await page.goto(appUrl("/matches?view=saved"));
    const savedCard = page.locator(".matches-page article.person-card").filter({
      has: page.locator(`a[href="/matches/${match!.id}"]`),
    });
    await expect(savedCard.getByRole("button", { name: "Request sent", exact: true })).toBeDisabled();
    await page.reload();
    await expect(savedCard.getByRole("button", { name: "Request sent", exact: true })).toBeDisabled();
    await expect(savedCard.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
    await savedCard.getByRole("link", { name: "View match", exact: true }).click();
    await expect(page.getByRole("link", { name: "View sent requests", exact: true })).toBeVisible();

    await recipientPage.goto(appUrl("/home"));
    await expect(recipientPage.getByRole("banner").getByRole("img", { name: "Builder's avatar", exact: true })).toBeVisible();
    await recipientPage.getByRole("link", { name: "Connection requests", exact: true }).click();
    await expect(recipientPage).toHaveURL(/\/connections$/);
    const incoming = recipientPage.locator(".connections-list article").filter({ hasText: `Planner ${marker}` });
    await expect(incoming.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
    const acceptedResponse = recipientPage.waitForResponse((response) => /\/api\/connections\/requests\/[^/]+\/accept$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
    await incoming.getByRole("button", { name: "Accept", exact: true }).click();
    expect((await acceptedResponse).ok()).toBe(true);
    await expect(incoming.getByRole("link", { name: "Message", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "You’re connected.", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open Connections", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect with context", exact: true })).toHaveCount(0);
    expect(await prisma.connectionRequest.count({ where: { senderId: userIds[0]!, receiverId: userIds[1]! } })).toBe(1);

    const usageBefore = await compilerUsage(userIds[0]!);
    await page.goto(appUrl("/compiler"));
    await page.locator(".compiler-input textarea").fill("Build a React app for a shared planning board with an accessible interface and a working first release.");
    const compiledResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/human-compiler" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Compile the team", exact: true }).click();
    const compilerResponse = await compiledResponse;
    expect(compilerResponse.ok()).toBe(true);
    const compiled = (await compilerResponse.json() as { data: CompilerProposal }).data;
    expect(compiled.proposalId).toMatch(/^[a-f\d-]{36}$/);
    const engineering = compiled.candidates.find(({ role }) => role === "Engineering lead");
    expect(engineering).toMatchObject({ candidate: { id: userIds[1]! }, roleFit: 100 });
    const engineeringCard = page.locator(".team-role-grid article").filter({ hasText: "Engineering lead" });
    await expect(engineeringCard.getByText("100% skill coverage", { exact: true })).toBeVisible();
    await expect(engineeringCard.getByText(/Skills are self-declared, not verified qualifications/)).toBeVisible();
    expect(await compilerUsage(userIds[0]!)).toBe(usageBefore + 1);
    const savedResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/constellations" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Create Constellation", exact: true }).click();
    const saveResponse = await savedResponse;
    expect(saveResponse.ok()).toBe(true);
    const saveInput = saveResponse.request().postDataJSON() as { proposalId: string; objective: string; candidateIds: string[]; visibility: string };
    expect(saveInput.proposalId).toBe(compiled.proposalId);
    const saved = (await saveResponse.json() as { data: { constellation: { id: string } } }).data.constellation;
    await expect(page.getByRole("link", { name: "View constellation", exact: true })).toHaveAttribute("href", `/constellations/${saved.id}`);
    const replay = await page.request.post(appUrl("/api/constellations"), { data: saveInput, headers: { origin: APP_ORIGIN } });
    expect(replay).toBeOK();
    expect((await replay.json() as { data: { constellation: { id: string } } }).data.constellation.id).toBe(saved.id);
    expect(await compilerUsage(userIds[0]!)).toBe(usageBefore + 1);
    expect(await prisma.constellation.count({ where: { creatorId: userIds[0]! } })).toBe(1);
    const savedMembers = await prisma.constellationMember.findMany({ where: { constellationId: saved.id } });
    expect(savedMembers.length).toBeGreaterThan(0);
    expect(savedMembers.every(({ status }) => status === "PROPOSED")).toBe(true);
    expect(await prisma.notification.count({ where: { actorId: userIds[0]!, type: "CONSTELLATION_INVITE" } })).toBe(0);
    expect(pageErrors).toEqual([]);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("matching-v2-grounded-team.png"), fullPage: true });
  } finally {
    await page.close();
    await recipientContext.close();
    try {
      if (userIds.length) {
        const conversations = await prisma.conversation.findMany({ where: { participants: { some: { userId: { in: userIds } } } }, select: { id: true } });
        await prisma.conversation.deleteMany({ where: { id: { in: conversations.map(({ id }) => id) } } });
        await prisma.constellation.deleteMany({ where: { creatorId: { in: userIds } } });
        await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { targetUserId: { in: userIds } }] } });
        await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.aIRequest.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      if (goalId) await prisma.goal.deleteMany({ where: { id: goalId } });
      await prisma.skill.deleteMany({ where: { id: { in: skillIds } } });
      await prisma.need.deleteMany({ where: { id: { in: needIds } } });
      await prisma.offer.deleteMany({ where: { id: { in: offerIds } } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
