import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { CURRENT_PRIVACY, CURRENT_TERMS } from "../../src/lib/legal/catalog";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

type Actor = { id: string; email: string; password: string; name: string; referralCode: string };
async function actor(prisma: PrismaClient, owned: string[], firstName: string): Promise<Actor> {
  const { hash } = await import("bcryptjs");
  const marker = crypto.randomUUID().slice(0, 8); const password = "NetworkWorkspace123!";
  const user = await prisma.user.create({ data: {
    email: `network-workspace-${marker}@nexus.test`, passwordHash: await hash(password, 12), referralCode: `NW-${marker}`,
    ...await currentLegalAcceptanceData(prisma), status: "ACTIVE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
    profile: { create: { firstName, lastName: marker, headline: "Building accessible products with engineering and design", city: "Bengaluru", country: "India", timezone: "Asia/Kolkata", languages: ["English"] } },
    preference: { create: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", messagingPermission: "REQUESTS" } }, notificationSetting: { create: {} },
  } });
  owned.push(user.id); return { id: user.id, email: user.email, password, name: `${firstName} ${marker}`, referralCode: user.referralCode };
}
async function login(page: Page, testInfo: TestInfo, member: Actor) {
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, member.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: member.email, password: member.password }, headers: { origin: APP_ORIGIN, ...headers } }); expect(response).toBeOK();
  const token = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="))?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Network fixture login did not issue a session");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
}
async function cleanup(prisma: PrismaClient, owned: string[]) {
  try {
    if (!owned.length) return;
    await prisma.conversation.deleteMany({ where: { participants: { some: { userId: { in: owned } } } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: owned } }, { targetUserId: { in: owned } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: owned } } });
    await prisma.aIRequest.deleteMany({ where: { userId: { in: owned } } });
    await prisma.user.deleteMany({ where: { id: { in: owned } } });
  } finally { await prisma.$disconnect(); }
}
async function geometry(page: Page) {
  // A streamed route briefly contains both its loading fallback and hidden
  // application tree. Measure only the committed, visible workspace.
  await expect(page.locator(".standalone-state")).toHaveCount(0);
  const main = page.locator("#main-content"); await expect(main).toHaveCount(1);
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(0, 0);
  await expect.poll(() => main.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(main); await expectNonOverlappingControls(main); await expectAccessibleSmoke(page);
  await expectTextContrast(main.getByRole("heading", { level: 1 }));
}
async function diagnose(page: Page, testInfo: TestInfo, stage: string, error: unknown) {
  await testInfo.attach("network-workspaces-failure", { body: JSON.stringify({ stage, error: error instanceof Error ? error.stack : String(error) }), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("network-workspace-failure.png"), timeout: 3_000 });
}

test.describe("compact network workspaces", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires an opted-in disposable database."); assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Use exactly the guarded nexus_test database");
    page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  });

  test("connections, referral panes, help and legal pages stay compact across themes and sizes", async ({ page }, testInfo) => {
    test.setTimeout(240_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const owned: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page); let stage = "Prepare isolated fixtures"; let failed = false;
    try {
      const owner = await actor(prisma, owned, "Network"); const peer = await actor(prisma, owned, "Designer"); const incoming = await actor(prisma, owned, "Mentor"); const outgoing = await actor(prisma, owned, "Builder");
      const [userAId, userBId] = [owner.id, peer.id].sort();
      await prisma.connection.create({ data: { userAId: userAId!, userBId: userBId!, relationshipType: "COLLABORATION", introduction: "Compare your engineering and product design goals for an accessible education tool.",
        conversation: { create: { kind: "DIRECT", participants: { create: [{ userId: owner.id }, { userId: peer.id }] } } },
        relationship: { create: { userAId: userAId!, userBId: userBId!, relationshipType: "COLLABORATION", introductionReason: "Complementary product capabilities" } },
      } });
      await prisma.connectionRequest.createMany({ data: [
        { senderId: incoming.id, receiverId: owner.id, relationshipType: "MENTORSHIP", reason: "Share what we learned while building useful and accessible products.", commonGround: "Inclusive design", message: "Could we compare our ideas next week?" },
        { senderId: owner.id, receiverId: outgoing.id, relationshipType: "COLLABORATION", reason: "Explore a collaboration combining design research with reliable engineering." },
      ] });
      const now = new Date();
      await prisma.referral.create({ data: { inviterId: owner.id, recipientId: peer.id, code: owner.referralCode, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", createdAt: now, registeredAt: now, onboardedAt: now, activatedAt: now, rewardedAt: now } });
      await login(page, testInfo, owner);
      for (const theme of ["light", "dark"] as const) {
        await page.goto(appUrl("/connections"));
        await selectApplicationTheme(page, theme);
        for (const width of [1440, 768, 390, 320]) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          for (const tab of ["network", "received", "sent"]) {
            stage = `Connections ${tab} ${theme} ${width}`; await page.goto(appUrl(`/connections?tab=${tab}`));
            await expect(page.locator(".connections-list article")).toHaveCount(1); await geometry(page);
            if (width >= 768) expect((await page.locator(".connections-list article").boundingBox())!.height).toBeLessThan(235);
            await page.screenshot({ path: testInfo.outputPath(`connections-${tab}-${theme}-${width}.png`), fullPage: width >= 768 });
            if (tab === "received" && [320, 1440].includes(width)) {
              await page.getByRole("button", { name: `View details for ${incoming.name}`, exact: true }).click();
              const dialog = page.getByRole("dialog", { name: `Connection details for ${incoming.name}`, exact: true });
              await expect(dialog.getByText("Inclusive design", { exact: true })).toBeVisible(); await expectControlsWithinViewport(dialog); await expectNonOverlappingControls(dialog);
              await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
            }
          }
          for (const tab of ["invite", "activity", "rewards"]) {
            stage = `Referrals ${tab} ${theme} ${width}`; await page.goto(appUrl(`/referrals?tab=${tab}`));
            await expect(page.getByRole("region", { name: "Referral summary", exact: true })).toBeVisible(); await geometry(page);
            await expect(page.locator("#main-content")).not.toContainText(peer.email);
            await page.screenshot({ path: testInfo.outputPath(`referrals-${tab}-${theme}-${width}.png`), fullPage: width >= 768 });
          }
          stage = `Help ${theme} ${width}`; await page.goto(appUrl("/help")); await geometry(page);
          await page.screenshot({ path: testInfo.outputPath(`help-${theme}-${width}.png`), fullPage: width >= 768 });
          await page.getByRole("searchbox", { name: "Search help", exact: true }).fill("mutual consent");
          await expect(page.locator("details[open]")).toContainText("When is my identity revealed"); await geometry(page);
          for (const document of [CURRENT_PRIVACY, CURRENT_TERMS]) {
            const path = document.kind === "PRIVACY" ? "privacy" : "terms"; stage = `${path} ${theme} ${width}`;
            await page.goto(appUrl(`/${path}`)); await expect(page.getByRole("heading", { level: 1, name: document.title, exact: true })).toBeVisible(); await geometry(page);
            expect(await page.locator("article section h2").allTextContents()).toEqual(document.sections.map((section) => section.heading));
            await page.locator("summary").click(); await expect(page.getByRole("navigation", { name: "Document sections", exact: true })).toBeVisible(); await geometry(page);
            await page.screenshot({ path: testInfo.outputPath(`${path}-${theme}-${width}.png`) });
          }
        }
      }
      stage = "Search, filters and keyboard"; await page.goto(appUrl("/connections?tab=network")); await expect(page.locator(".connections-list article")).toHaveCount(1);
      await page.getByRole("searchbox", { name: "Search connections" }).fill("no-such-member"); await expect(page.getByRole("heading", { name: "No matching people.", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Clear search", exact: true }).click(); await expect(page.locator(".connections-list article")).toHaveCount(1);
      await page.goto(appUrl("/help")); await page.getByRole("searchbox", { name: "Search help" }).fill("no matching question xyz"); await expect(page.getByRole("heading", { name: "No matching answers" })).toBeVisible();
      await page.getByRole("button", { name: "Clear search and filters" }).click(); await expect(page.getByRole("searchbox", { name: "Search help" })).toHaveValue("");
      await page.locator("#report-and-block summary").focus(); await page.keyboard.press("Enter"); await expect(page.locator("#report-and-block")).toHaveAttribute("open", "");
      await page.emulateMedia({ reducedMotion: "reduce" }); await page.goto(appUrl("/referrals?tab=rewards")); await expect(page.getByRole("heading", { name: "Your referral rewards" })).toBeVisible(); await geometry(page);
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await page.close(); try { await cleanup(prisma, owned); } catch (error) { if (!failed) throw error; } }
  });

  test("withdraw, renewed consent, private feedback and referral invitations persist", async ({ page, browser }, testInfo) => {
    test.setTimeout(150_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const owned: string[] = [];
    const peerContext = await browser.newContext({ viewport: { width: 390, height: 844 } }); const peerPage = await peerContext.newPage();
    const errors: string[] = []; for (const surface of [page, peerPage]) surface.on("pageerror", (error) => errors.push(error.message)); let failed = false; let stage = "Prepare members";
    try {
      const owner = await actor(prisma, owned, "Maker"); const peer = await actor(prisma, owned, "Partner");
      await login(page, testInfo, owner); await login(peerPage, testInfo, peer); await page.setViewportSize({ width: 390, height: 844 });
      const send = async () => apiData<{ request: { id: string } }>(await page.request.post(appUrl("/api/connections"), { headers: { origin: APP_ORIGIN }, data: { receiverId: peer.id, relationshipType: "COLLABORATION", reason: "Compare our engineering and design goals for accessible education tools." } }));
      const first = await send(); stage = "Withdraw with confirmation";
      await page.goto(appUrl("/connections?tab=sent")); await page.getByRole("button", { name: "Withdraw", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "Withdraw invitation?", exact: true }); await confirm.getByRole("button", { name: "Keep invitation", exact: true }).click();
      expect((await prisma.connectionRequest.findUniqueOrThrow({ where: { id: first.request.id } })).status).toBe("PENDING");
      await page.getByRole("button", { name: "Withdraw", exact: true }).click(); await confirm.getByRole("button", { name: "Withdraw invitation", exact: true }).click();
      await expect(page.getByRole("heading", { name: "No pending invitations.", exact: true })).toBeVisible();
      expect((await prisma.connectionRequest.findUniqueOrThrow({ where: { id: first.request.id } })).status).toBe("CANCELLED");
      const second = await send(); expect(second.request.id).not.toBe(first.request.id);
      stage = "Receiver accepts new request"; await peerPage.goto(appUrl("/connections"));
      await peerPage.getByRole("button", { name: "Accept", exact: true }).click(); await expect(peerPage.locator(".connections-list article").getByRole("link", { name: "Message", exact: true })).toBeVisible();
      const connection = await prisma.connection.findUniqueOrThrow({ where: { requestId: second.request.id }, include: { conversation: true } }); expect(connection.status).toBe("ACTIVE");
      stage = "Private feedback"; await peerPage.getByRole("button", { name: `Share private feedback for ${owner.name}`, exact: true }).click();
      const feedback = peerPage.getByRole("dialog", { name: `Private feedback for ${owner.name}`, exact: true }); await feedback.getByRole("radio", { name: "Useful", exact: true }).check();
      await feedback.getByRole("textbox", { name: "Reason (optional)", exact: true }).fill("Aligned goals and a practical next conversation."); await feedback.getByRole("button", { name: "Save private feedback", exact: true }).click();
      await expect(feedback).toHaveCount(0); expect((await prisma.connectionFeedback.findUniqueOrThrow({ where: { connectionId_userId: { connectionId: connection.id, userId: peer.id } } })).rating).toBe("USEFUL");
      await page.goto(appUrl("/connections?tab=network")); await expect(page.locator(".connections-list article")).toHaveCount(1); await expect(page.locator("#main-content")).not.toContainText("Aligned goals and a practical next conversation.");
      stage = "Actual referral invitation"; await page.goto(appUrl("/referrals")); await expect(page.getByRole("textbox", { name: "Your referral link", exact: true })).toHaveValue(appUrl(`/signup?ref=${owner.referralCode}`));
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN }); await page.getByRole("button", { name: "Copy link", exact: true }).click();
      await expect(page.getByText("Referral link copied.", { exact: true })).toBeVisible(); expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(appUrl(`/signup?ref=${owner.referralCode}`));
      const invitedEmail = `invited-${crypto.randomUUID()}@nexus.test`;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await page.getByRole("textbox", { name: "Email address", exact: true }).fill(invitedEmail);
        const submitted = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/referrals" && response.request().method() === "POST");
        await page.getByRole("button", { name: "Send invitation", exact: true }).click(); expect((await submitted).ok()).toBe(true);
        await expect(page.getByRole("button", { name: "Send invitation", exact: true })).toBeEnabled();
        await expect(page.getByText(/^Invitation request accepted\./)).toBeVisible();
      }
      expect(await prisma.referral.count({ where: { inviterId: owner.id } })).toBe(1);
      const referral = await prisma.referral.findFirstOrThrow({ where: { inviterId: owner.id } });
      expect(await prisma.emailJob.count({ where: { sourceId: referral.id, templateKey: "REFERRAL_INVITATION" } })).toBe(1);
      await page.getByRole("navigation", { name: "Referral sections", exact: true }).getByRole("link", { name: "Activity", exact: true }).click();
      await expect(page.getByText("Invitation recorded", { exact: true })).toBeVisible(); await expect(page.locator("#main-content")).not.toContainText(invitedEmail);
      await page.reload(); await expect(page.getByText("Invitation recorded", { exact: true })).toBeVisible();
      stage = "Linked safety flow records report and block independently";
      await page.goto(appUrl(`/report?user=${peer.id}`));
      await page.getByRole("textbox", { name: "What happened?", exact: true }).fill("Verifying an explicit safety report and contact restriction using disposable members.");
      await expect(page.getByRole("checkbox", { name: /Block this person after reporting/ })).toBeChecked();
      await page.getByRole("button", { name: "Submit private report", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Your report was received.", exact: true })).toBeVisible();
      await expect(page.getByText("The account is blocked from contacting you.", { exact: true })).toBeVisible();
      expect(await prisma.report.count({ where: { reporterId: owner.id, reportedUserId: peer.id } })).toBe(1);
      expect(await prisma.block.count({ where: { blockerId: owner.id, blockedId: peer.id } })).toBe(1);
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).status).toBe("ENDED");
      await geometry(page);
      expect(errors).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await Promise.allSettled([page.close(), peerContext.close()]); try { await cleanup(prisma, owned); } catch (error) { if (!failed) throw error; } }
  });
});
