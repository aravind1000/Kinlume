import { expect, test, type Page, type Response, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

type Actor = { id: string; email: string; password: string; firstName: string; lastName: string };
type ProfileDto = { id: string; profile: { firstName: string | null; lastName: string | null; headline: string | null; bio: string | null; currentFocus: string | null; avatarUrl: string | null }; skills: { skill: { name: string }; visibility: string }[]; viewer?: { connectionStatus: string; canRequest: boolean; conversationId: string | null } };
const widths = [1440, 768, 390, 320];
const responseFor = (page: Page, path: string, method: string) => page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Profile workflow request returned HTTP ${response.status()}`).toBe(true);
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
async function profileLayout(page: Page, testInfo: TestInfo, root: string, prefix: string) {
  for (const theme of ["light", "dark"] as const) {
    await appearance(page, theme);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
      await geometry(page, root); await expectTextContrast(page.locator(`${root} h1`));
      const primaryAction = root === ".profile-editor"
        ? page.getByRole("button", { name: "Save profile", exact: true }).first()
        : root === ".profile-page"
          ? page.getByRole("link", { name: "Edit profile", exact: true })
          : page.getByRole("button", { name: "Connect with context", exact: true });
      await expect(primaryAction).toBeEnabled(); await expectTextContrast(primaryAction);
      await page.screenshot({ path: testInfo.outputPath(`${prefix}-${theme}-${width}.png`) });
      if (root === ".profile-editor" && width < 640) {
        for (const tab of ["About", "Focus", "Skills & interests", "Goals", "Needs & offers", "Privacy"]) {
          await page.getByRole("tab", { name: tab, exact: true }).click();
          await geometry(page, root);
          await expect(page.getByRole("tabpanel", { name: tab, exact: true })).toBeVisible();
          await page.screenshot({ path: testInfo.outputPath(`${prefix}-${theme}-${width}-${tab.toLowerCase().replaceAll(/[^a-z]+/g, "-")}.png`) });
        }
        await page.getByRole("tab", { name: "Basics", exact: true }).click();
      }
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" }); await geometry(page, root);
  expect(await page.locator(root).evaluate((element) => element.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"))).toBe(false);
}
async function fixture(prisma: PrismaClient, ownedIds: string[]): Promise<Actor[]> {
  const { hash } = await import("bcryptjs"); const marker = crypto.randomUUID().slice(0, 8); const password = "ProfileWorkspace123!";
  const passwordHash = await hash(password, 12); const legal = await currentLegalAcceptanceData(prisma);
  const actors: Actor[] = [];
  for (const role of ["Owner", "Visitor"]) {
    const email = `profile-workspace-${role.toLowerCase()}-${marker}@nexus.test`; const firstName = `Profile${role}${marker}`; const lastName = "Member";
    const user = await prisma.user.create({ data: {
      email, passwordHash, referralCode: `PW-${role}-${marker}`, ...legal,
      status: "ACTIVE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: "VISIBLE",
      profile: { create: { firstName, lastName, headline: "Building accessible collaboration products", bio: "Exploring useful product collaborations.", currentFocus: "Useful learning products", languages: ["English"], city: "Bengaluru", country: "India", countryCode: "IN" } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", relationshipTypes: ["COLLABORATION"], communicationModes: ["TEXT"], messagingPermission: "REQUESTS" } },
      notificationSetting: { create: {} },
    } });
    ownedIds.push(user.id); actors.push({ id: user.id, email, password, firstName, lastName });
  }
  return actors;
}
async function login(page: Page, testInfo: TestInfo, actor: Actor) {
  page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, actor.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: actor.email, password: actor.password }, headers: { origin: APP_ORIGIN, ...headers } });
  expect(response).toBeOK();
  const cookie = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="));
  const token = cookie?.value.match(/^nexus_session=([^;]+)/)?.[1]; if (!token) throw new Error("Profile fixture login did not issue a session");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
  expect(await page.request.get(appUrl("/api/auth/session"))).toBeOK();
}
async function cleanup(prisma: PrismaClient, ownedIds: string[]) {
  try {
    if (!ownedIds.length) return;
    // The fixture owns these exact inventory rows and local files, never an upload directory.
    const media = await prisma.storageObject.findMany({ where: { ownerId: { in: ownedIds } }, select: { id: true, provider: true, objectKey: true } });
    // Detach only these owned avatars before the storage exact-reference delete guard.
    await prisma.profile.updateMany({ where: { userId: { in: ownedIds }, avatarStorageObjectId: { in: media.map(({ id }) => id) } }, data: { avatarStorageObjectId: null, avatarUrl: null } });
    const path = await import("node:path"); const { unlink } = await import("node:fs/promises"); const root = path.resolve(".nexus-data/uploads");
    for (const object of media) {
      if (object.provider !== "local") throw new Error("Profile fixtures must use local storage, never an external bucket");
      const target = path.resolve(root, object.objectKey);
      if (!target.startsWith(root + path.sep)) throw new Error("Refusing profile fixture cleanup outside local uploads");
      await unlink(target).catch((error: unknown) => { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; });
    }
    await prisma.storageObject.deleteMany({ where: { id: { in: media.map(({ id }) => id) } } });
    const conversations = await prisma.conversation.findMany({ where: { participants: { some: { userId: { in: ownedIds } }, every: { userId: { in: ownedIds } } } }, select: { id: true } });
    await prisma.conversation.deleteMany({ where: { id: { in: conversations.map(({ id }) => id) } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ownedIds } }, { targetUserId: { in: ownedIds } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.aIRequest.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.user.deleteMany({ where: { id: { in: ownedIds } } });
  } finally { await prisma.$disconnect(); }
}
async function diagnose(page: Page, testInfo: TestInfo, stage: string, cause: unknown) {
  await testInfo.attach("profile-workspace-failure", { body: JSON.stringify({ stage, error: cause instanceof Error ? cause.stack ?? cause.message : String(cause) }, null, 2), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("profile-workspace-failure.png"), timeout: 3_000 });
}

test.describe("compact profile workspace", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Profile journeys require an opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Profile journeys require exactly the guarded nexus_test database");
    if (process.env.STORAGE_PROVIDER && process.env.STORAGE_PROVIDER !== "local") throw new Error("Profile upload journey requires local fixture storage");
    page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  });

  test("identity, photo, focus, skills and privacy persist across own and public profiles", async ({ page, browser }, testInfo) => {
    test.setTimeout(240_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const ownedIds: string[] = []; const visitorContext = await browser.newContext(); const visitorPage = await visitorContext.newPage();
    const errors: string[] = []; for (const target of [page, visitorPage]) target.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page); const visitorViolations = await installCspRecorder(visitorPage); let failed = false; let stage = "Create disposable profile actors";
    try {
      const actors = await fixture(prisma, ownedIds); const owner = actors[0]!; const visitor = actors[1]!;
      await login(page, testInfo, owner); await login(visitorPage, testInfo, visitor);
      expect(await prisma.skill.count({ where: { name: { in: ["React", "TypeScript"] } } })).toBe(2);
      stage = "Edit actual identity and public photo";
      await page.goto(appUrl("/profile")); await page.getByRole("link", { name: "Edit profile", exact: true }).click();
      await expect(page).toHaveURL(/\/profile\/edit$/);
      await page.getByRole("textbox", { name: "First name", exact: true }).fill("Asha");
      await page.getByRole("textbox", { name: "Last name", exact: true }).fill(`Rao${owner.id.slice(-5)}`);
      const name = `Asha Rao${owner.id.slice(-5)}`; const headline = "React engineer building accessible learning tools";
      await page.getByRole("textbox", { name: "Headline", exact: true }).fill(headline);
      const image = await sharp({ create: { width: 48, height: 48, channels: 3, background: "#365b7d" } }).png().toBuffer();
      const uploading = responseFor(page, "/api/uploads", "POST");
      await page.getByLabel("Profile photo", { exact: true }).setInputFiles({ name: "profile-fixture.png", mimeType: "image/png", buffer: image });
      const uploaded = (await responseData<{ object: { id: string; url: string } }>(await uploading)).object;
      await expect(page.locator(".profile-photo-editor img")).toHaveAttribute("src", uploaded.url);
      await expect.poll(() => page.locator(".profile-photo-editor img").evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      stage = "Edit focus and independently private context";
      await page.getByRole("tab", { name: "About", exact: true }).click();
      const privateBio = `Private planning context ${owner.id}`; await page.getByRole("textbox", { name: "Bio", exact: true }).fill(privateBio);
      await page.getByRole("tab", { name: "Focus", exact: true }).click();
      let focus = "Finding design collaborators for an accessible classroom prototype";
      await page.getByRole("textbox", { name: "Current focus", exact: true }).fill(focus);
      await page.getByRole("textbox", { name: "Currently learning", exact: true }).fill("Accessible product research");
      await page.getByRole("tab", { name: "Skills & interests", exact: true }).click();
      await page.getByRole("button", { name: "Add skill", exact: true }).click();
      await page.getByRole("textbox", { name: "skills entry 1", exact: true }).fill("React");
      await page.getByRole("combobox", { name: "skills 1 visibility", exact: true }).selectOption("PUBLIC");
      await page.getByRole("combobox", { name: "Skill 1 proficiency", exact: true }).selectOption("ADVANCED");
      await page.getByRole("button", { name: "Add skill", exact: true }).click();
      await page.getByRole("textbox", { name: "skills entry 2", exact: true }).fill("TypeScript");
      await page.getByRole("combobox", { name: "skills 2 visibility", exact: true }).selectOption("PRIVATE");
      await page.getByRole("tab", { name: "Privacy", exact: true }).click();
      await page.getByRole("combobox", { name: "bio visibility", exact: true }).selectOption("PRIVATE");
      await page.getByRole("combobox", { name: "currentFocus visibility", exact: true }).selectOption("PUBLIC");
      await page.getByRole("combobox", { name: "avatarUrl visibility", exact: true }).selectOption("PUBLIC");
      stage = "Check editor layout and persist the full profile";
      await page.getByRole("tab", { name: "Basics", exact: true }).click();
      await profileLayout(page, testInfo, ".profile-editor", "profile-editor");
      await expectTextContrast(page.getByRole("button", { name: "Save profile", exact: true }).first());
      const saving = responseFor(page, "/api/me", "PATCH"); await page.getByRole("button", { name: "Save profile", exact: true }).first().click();
      const saveResponse = await saving;
      expect(saveResponse.request().postDataJSON()).toMatchObject({ firstName: "Asha", headline, currentFocus: focus, bio: privateBio, fieldPrivacy: { bio: "PRIVATE", currentFocus: "PUBLIC", avatarUrl: "PUBLIC" }, identityGraph: { skills: [{ name: "React", visibility: "PUBLIC", proficiency: "ADVANCED" }, { name: "TypeScript", visibility: "PRIVATE" }] } });
      expect((await responseData<{ user: ProfileDto }>(saveResponse)).user.id).toBe(owner.id);
      await expect(page).toHaveURL(/\/profile$/); await page.reload();
      await expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
      await expect(page.getByText(privateBio, { exact: true })).toBeVisible(); await expect(page.getByText(focus, { exact: true })).toBeVisible();
      await expect(page.locator(".profile-page").getByText("TypeScript", { exact: true })).toBeVisible();
      await expect(page.locator(".profile-hero img")).toHaveAttribute("src", uploaded.url);
      stage = "Save an actual quick-focus edit from the mobile profile";
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Edit focus", exact: true }).click();
      const focusDialog = page.getByRole("dialog", { name: "Edit profile focus", exact: true });
      await expect(focusDialog).toBeVisible();
      focus = "Validating an accessible classroom prototype with design collaborators";
      await focusDialog.getByRole("textbox", { name: "Current focus", exact: true }).fill(focus);
      await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(focusDialog); await expectNonOverlappingControls(focusDialog);
      await page.screenshot({ path: testInfo.outputPath("own-profile-mobile-edit-focus.png") });
      const savingFocus = responseFor(page, "/api/me", "PATCH");
      await focusDialog.getByRole("button", { name: "Save changes", exact: true }).click();
      const focusResponse = await savingFocus;
      expect(focusResponse.request().postDataJSON()).toMatchObject({ currentFocus: focus });
      expect((await responseData<{ user: ProfileDto }>(focusResponse)).user.profile.currentFocus).toBe(focus);
      await expect(focusDialog).toHaveCount(0); await expect(page.getByText(focus, { exact: true })).toBeVisible();
      expect((await prisma.profile.findUniqueOrThrow({ where: { userId: owner.id }, select: { currentFocus: true } })).currentFocus).toBe(focus);
      await page.reload(); await expect(page.getByText(focus, { exact: true })).toBeVisible();
      stage = "Verify own and public profiles at all responsive sizes";
      await profileLayout(page, testInfo, ".profile-page", "own-profile");
      await visitorPage.goto(appUrl(`/profile/${owner.id}`));
      await expect(visitorPage.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
      await expect(visitorPage.locator(".public-profile-page").getByText(focus, { exact: true })).toBeVisible();
      await expect(visitorPage.locator(".public-profile-page").getByText("React", { exact: true })).toBeVisible();
      await expect(visitorPage.locator(".public-profile-page").getByText(privateBio, { exact: true })).toHaveCount(0);
      await expect(visitorPage.locator(".public-profile-page").getByText("TypeScript", { exact: true })).toHaveCount(0);
      await expect(visitorPage.locator(".public-profile-hero img")).toHaveAttribute("src", uploaded.url);
      await expect.poll(() => visitorPage.locator(".public-profile-hero img").evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const publicProfile = (await apiData<{ user: ProfileDto }>(await visitorPage.request.get(appUrl(`/api/profile/${owner.id}`)))).user;
      expect(publicProfile.profile).toMatchObject({ firstName: "Asha", headline, bio: null, currentFocus: focus, avatarUrl: uploaded.url });
      expect(publicProfile.skills.map(({ skill }) => skill.name)).toEqual(["React"]);
      await profileLayout(visitorPage, testInfo, ".public-profile-page", "public-profile");
      stage = "Revoke photo and verify the old authorized URL stops working";
      await page.goto(appUrl("/profile/edit")); const removing = responseFor(page, "/api/uploads", "DELETE");
      await page.getByRole("button", { name: "Remove photo", exact: true }).click();
      expect(await responseData<{ removed: boolean }>(await removing)).toMatchObject({ removed: true });
      await expect(page.locator(".profile-photo-editor img")).toHaveCount(0);
      expect((await visitorPage.request.get(appUrl(uploaded.url))).status()).toBe(404);
      await visitorPage.reload(); await expect(visitorPage.locator(".public-profile-hero img")).toHaveCount(0);
      expect(errors).toEqual([]); expect(violations).toEqual([]); expect(visitorViolations).toEqual([]);
    } catch (cause) { failed = true; await diagnose(page, testInfo, stage, cause).catch(() => undefined); throw cause; }
    finally {
      // Close both live sessions before deleting fixture actors used by their event streams.
      await Promise.allSettled([page.close(), visitorContext.close()]);
      try { await cleanup(prisma, ownedIds); } catch (cause) { if (!failed) throw cause; }
    }
  });

  test("profile connection actions reflect pending, accepted and messageable state after reload", async ({ page, browser }, testInfo) => {
    test.setTimeout(120_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const recipientContext = await browser.newContext(); const recipientPage = await recipientContext.newPage();
    const errors: string[] = []; for (const target of [page, recipientPage]) target.on("pageerror", (error) => errors.push(error.message));
    let failed = false; let stage = "Create isolated connection actors";
    try {
      const actors = await fixture(prisma, ownedIds); const sender = actors[0]!; const recipient = actors[1]!;
      await login(page, testInfo, sender); await login(recipientPage, testInfo, recipient);
      await page.goto(appUrl(`/profile/${recipient.id}`));
      stage = "Request a contextual connection from the visible profile";
      await page.getByRole("button", { name: "Connect with context", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: `Connect with ${recipient.firstName} ${recipient.lastName}`, exact: true });
      const reason = "Your accessible learning work is relevant to my classroom prototype. I can contribute product engineering.";
      await dialog.getByRole("textbox", { name: "Why would you like to meet?", exact: true }).fill(reason);
      await dialog.getByRole("combobox", { name: "Relationship type", exact: true }).selectOption("COLLABORATION");
      const requesting = responseFor(page, "/api/connections", "POST"); await dialog.getByRole("button", { name: "Send request", exact: true }).click();
      const request = (await responseData<{ request: { id: string; receiverId: string; status: string } }>(await requesting)).request;
      expect(request).toMatchObject({ receiverId: recipient.id, status: "PENDING" });
      await page.reload(); await expect(page.getByText("Request sent", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Connect with context", exact: true })).toHaveCount(0);
      stage = "Recipient sees and accepts the real pending request";
      await recipientPage.goto(appUrl(`/profile/${sender.id}`));
      await recipientPage.getByRole("link", { name: "Review request", exact: true }).click();
      const incoming = recipientPage.locator(".connections-list article").filter({ hasText: `${sender.firstName} ${sender.lastName}` });
      const accepting = responseFor(recipientPage, `/api/connections/requests/${request.id}/accept`, "POST"); await incoming.getByRole("button", { name: "Accept", exact: true }).click();
      await responseData<unknown>(await accepting);
      stage = "Confirmed profiles link to the accepted conversation";
      await page.reload(); const messageLink = page.locator(".public-profile-page").getByRole("link", { name: "Message", exact: true });
      await expect(messageLink).toBeVisible();
      const state = (await apiData<{ user: ProfileDto }>(await page.request.get(appUrl(`/api/profile/${recipient.id}`)))).user.viewer;
      expect(state).toMatchObject({ connectionStatus: "CONNECTED", canRequest: false }); expect(state?.conversationId).toBeTruthy();
      await messageLink.click(); await expect(page.locator(".message-composer textarea")).toBeVisible();
      const body = `Thanks for connecting. Let's discuss the accessible classroom prototype ${request.id.slice(-6)}.`;
      await page.locator(".message-composer textarea").fill(body);
      const sending = responseFor(page, `/api/conversations/${state!.conversationId!}/messages`, "POST"); await page.getByRole("button", { name: "Send message", exact: true }).click(); await responseData<unknown>(await sending);
      await recipientPage.goto(appUrl(`/profile/${sender.id}`)); await recipientPage.locator(".public-profile-page").getByRole("link", { name: "Message", exact: true }).click();
      await expect(recipientPage.locator(".chat-panel").getByText(body, { exact: true })).toBeVisible();
      expect(await prisma.message.count({ where: { conversationId: state!.conversationId!, senderId: sender.id, sanitizedBody: body } })).toBe(1);
      expect(errors).toEqual([]);
    } catch (cause) { failed = true; await diagnose(page, testInfo, stage, cause).catch(() => undefined); throw cause; }
    finally {
      // Failure diagnostics are captured above; streams must end before account cleanup.
      await Promise.allSettled([page.close(), recipientContext.close()]);
      try { await cleanup(prisma, ownedIds); } catch (cause) { if (!failed) throw cause; }
    }
  });
});
