import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

type Actor = { id: string; email: string; password: string; displayName: string };
type Block = { id: string; displayName: string; createdAt: string };
type BlockList = { blocks: Block[]; nextCursor: string | null };
const originHeaders = { origin: APP_ORIGIN };
const settingsPath = "/settings?tab=privacy#blocked-accounts";

function assertGuardedEnvironment(info: TestInfo) {
  assertAnonymousMutationEnvironment(info);
  if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) {
    throw new Error("Blocked-account fixtures require exactly the guarded nexus_test application database.");
  }
  if (info.config.workers !== 1 || info.project.retries !== 0) {
    throw new Error("Blocked-account journeys require one worker and zero retries.");
  }
  if (process.env.AI_PROVIDER !== "mock" || process.env.PAYMENT_PROVIDER !== "mock"
    || process.env.EMAIL_PROVIDER !== "capture" || process.env.STORAGE_PROVIDER !== "local") {
    throw new Error("Blocked-account journeys require the guarded local test providers.");
  }
}

async function createActors(prisma: PrismaClient, ownedIds: string[]): Promise<[Actor, Actor]> {
  const { hash } = await import("bcryptjs");
  const marker = randomUUID().slice(0, 8);
  const password = "BlockedAccountsFixture123!";
  const passwordHash = await hash(password, 12);
  const legal = await currentLegalAcceptanceData(prisma);
  const actors: Actor[] = [];
  for (const role of ["Owner", "Peer"]) {
    const firstName = `Block${role}`;
    const user = await prisma.user.create({ data: {
      email: `blocked-accounts-${role.toLowerCase()}-${marker}@nexus.test`, passwordHash,
      referralCode: `BA-${role}-${marker}`, ...legal, status: "ACTIVE", emailVerifiedAt: new Date(),
      onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: "VISIBLE",
      profile: { create: { firstName, lastName: marker, headline: "Building accessible community tools", timezone: "Asia/Kolkata", languages: ["English"] } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS", presenceVisibility: "NOBODY" } },
      profilePrivacy: { create: { field: "name", visibility: "PUBLIC" } },
      notificationSetting: { create: {} },
    } });
    ownedIds.push(user.id);
    actors.push({ id: user.id, email: user.email, password, displayName: `${firstName} ${marker}` });
  }
  return [actors[0]!, actors[1]!];
}

async function login(page: Page, actor: Actor, info: TestInfo) {
  const headers = trustedBrowserHeaders(isolatedClientIp(info, actor.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers);
  await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), {
    headers: { ...originHeaders, ...headers }, data: { email: actor.email, password: actor.password },
  });
  expect(response).toBeOK();
  const token = response.headersArray()
    .find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="))
    ?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Blocked-account fixture login did not issue a session.");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
  const session = await apiData<{ authenticated: boolean; user: { id: string } }>(await page.request.get(appUrl("/api/auth/session")));
  expect(session).toMatchObject({ authenticated: true, user: { id: actor.id } });
}

async function listBlocks(page: Page) {
  return apiData<BlockList>(await page.request.get(appUrl("/api/blocks")));
}

async function confirmUnblock(page: Page, block: Block) {
  const section = page.locator("section#blocked-accounts");
  await section.getByRole("button", { name: `Unblock ${block.displayName}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Unblock ${block.displayName}?`, exact: true });
  await expect(dialog).toBeVisible();
  const deleted = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/blocks" && response.request().method() === "DELETE");
  await dialog.getByRole("button", { name: "Unblock", exact: true }).click();
  const response = await deleted;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ blockId: block.id });
  expect(await response.json()).toEqual({ data: { unblocked: true, blockId: block.id } });
  await expect(dialog).toHaveCount(0);
  await expect(section.getByRole("status")).toContainText(`${block.displayName} has been unblocked.`);
  await expect(section.getByText("No blocked accounts", { exact: true })).toBeVisible();
}

async function cleanup(prisma: PrismaClient, ownedIds: string[], conversationIds: string[]) {
  try {
    if (conversationIds.length) await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    if (!ownedIds.length) return;
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ownedIds } }, { targetUserId: { in: ownedIds } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.aIRequest.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.user.deleteMany({ where: { id: { in: ownedIds } } });
  } finally { await prisma.$disconnect(); }
}

test.describe("blocked accounts", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({ page }, info) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires an opted-in disposable database.");
    test.skip(info.project.name !== "chromium", "Desktop and 320px coverage run once in Chromium.");
    assertGuardedEnvironment(info);
    page.setDefaultTimeout(12_000);
    page.setDefaultNavigationTimeout(20_000);
  });

  test("cancel and confirm unblock persist, preserve reverse blocks, and keep the old relationship ended", async ({ page, browser }, info) => {
    test.setTimeout(150_000);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const ownedIds: string[] = [];
    const conversationIds: string[] = [];
    const peerContext = await browser.newContext();
    const peerPage = await peerContext.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      const [owner, peer] = await createActors(prisma, ownedIds);
      await login(page, owner, info);
      await login(peerPage, peer, info);
      const { request } = await apiData<{ request: { id: string } }>(await page.request.post(appUrl("/api/connections"), {
        headers: originHeaders, data: { receiverId: peer.id, relationshipType: "COLLABORATION", reason: "Explore accessible community tools together." },
      }));
      const { connection } = await apiData<{ connection: { id: string; conversation: { id: string } | null } }>(
        await peerPage.request.post(appUrl(`/api/connections/requests/${request.id}/accept`), { headers: originHeaders }),
      );
      if (!connection.conversation) throw new Error("The accepted fixture connection must have a direct chat.");
      const conversationId = connection.conversation.id;
      conversationIds.push(conversationId);
      const { message } = await apiData<{ message: { id: string } }>(await page.request.post(appUrl(`/api/conversations/${conversationId}/messages`), {
        headers: originHeaders, data: { body: "Existing conversation before the safety block.", clientMutationId: randomUUID() },
      }));
      const { block } = await apiData<{ block: { id: string } }>(await page.request.post(appUrl("/api/blocks"), {
        headers: originHeaders, data: { userId: peer.id },
      }));
      const initialList = await listBlocks(page);
      expect(initialList).toEqual({ blocks: [{ id: block.id, displayName: peer.displayName, createdAt: expect.any(String) }], nextCursor: null });
      expect(await listBlocks(peerPage)).toEqual({ blocks: [], nextCursor: null });

      // Authentication, scope, and input checks use the same real outgoing block.
      const anonymous = await browser.newContext({
        extraHTTPHeaders: trustedBrowserHeaders(isolatedClientIp(info, "anonymous-block-list"), APP_ORIGIN),
      });
      try {
        expect((await anonymous.request.get(appUrl("/api/blocks"))).status()).toBe(401);
      } finally { await anonymous.close(); }
      const foreignDelete = await peerPage.request.delete(appUrl("/api/blocks"), {
        headers: originHeaders, data: { blockId: block.id },
      });
      expect(foreignDelete.status()).toBe(404);
      expect(await listBlocks(page)).toEqual(initialList);
      for (const [query, expectedStatus] of [
        [`blockerId=${owner.id}`, 422],
        [`userId=${owner.id}`, 422],
        ["limit=0", 422],
        ["limit=51", 422],
        ["limit=invalid", 422],
        ["limit=1&limit=2", 422],
        ["cursor=", 422],
        ["cursor=not-a-valid-cursor", 400],
      ] as const) {
        const rejected = await page.request.get(appUrl(`/api/blocks?${query}`));
        expect(rejected.status(), `Blocked accounts must reject ${query}`).toBe(expectedStatus);
      }
      const wrongOrigin = await page.request.delete(appUrl("/api/blocks"), {
        headers: { origin: "https://outside.example" }, data: { blockId: block.id },
      });
      // Canonical API admission rejects the origin before the route's CSRF guard.
      expect(wrongOrigin.status()).toBe(400);
      expect(await listBlocks(page)).toEqual(initialList);

      const namedBlock = initialList.blocks[0]!;
      const endedConnection = await prisma.connection.findUnique({ where: { id: connection.id }, select: { status: true, endedAt: true } });
      expect(endedConnection).toMatchObject({ status: "ENDED", endedAt: expect.any(Date) });
      expect(await prisma.conversation.findUnique({ where: { id: conversationId }, select: { status: true } })).toEqual({ status: "ENDED" });

      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(appUrl(settingsPath));
      const section = page.locator("section#blocked-accounts");
      await expect(section.getByRole("heading", { name: "Blocked accounts", exact: true })).toBeVisible();
      await selectApplicationTheme(page, "light");
      await expect(section.getByText(peer.displayName, { exact: true })).toBeVisible();
      for (const viewport of [{ width: 1440, height: 1000, theme: "light" }, { width: 320, height: 844, theme: "dark" }] as const) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await selectApplicationTheme(page, viewport.theme);
        await section.scrollIntoViewIfNeeded();
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(section);
        await expectAccessibleSmoke(page);
        await page.screenshot({ path: info.outputPath(`blocked-accounts-${viewport.width}-${viewport.theme}.png`), animations: "disabled" });
        const trigger = section.getByRole("button", { name: `Unblock ${namedBlock.displayName}`, exact: true });
        await trigger.click();
        const dialog = page.getByRole("dialog", { name: `Unblock ${namedBlock.displayName}?`, exact: true });
        await expect(dialog).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(dialog);
        await expect(page.locator(".resource-dialog-backdrop")).toHaveCSS("opacity", "1");
        await page.screenshot({ path: info.outputPath(`unblock-confirmation-${viewport.width}-${viewport.theme}.png`), animations: "disabled" });
        await dialog.getByRole("button", { name: "Keep blocked", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        expect(await listBlocks(page)).toEqual(initialList);
      }

      await confirmUnblock(page, namedBlock);
      await page.reload();
      await expect(section.getByText("No blocked accounts", { exact: true })).toBeVisible();
      expect(await listBlocks(page)).toEqual({ blocks: [], nextCursor: null });
      expect(await prisma.connection.findUnique({ where: { id: connection.id }, select: { status: true, endedAt: true } })).toEqual(endedConnection);

      // A fresh own block can be removed while the peer's independent block remains.
      const ownAgain = await apiData<{ block: { id: string } }>(await page.request.post(appUrl("/api/blocks"), { headers: originHeaders, data: { userId: peer.id } }));
      const reverse = await apiData<{ block: { id: string } }>(await peerPage.request.post(appUrl("/api/blocks"), { headers: originHeaders, data: { userId: owner.id } }));
      const reverseList = await listBlocks(peerPage);
      expect(reverseList.blocks.map(({ id }) => id)).toEqual([reverse.block.id]);
      const privateList = await listBlocks(page);
      expect(privateList).toEqual({ blocks: [{ id: ownAgain.block.id, displayName: "Blocked account", createdAt: expect.any(String) }], nextCursor: null });
      await page.reload();
      await expect(section.getByRole("button", { name: "Unblock Blocked account", exact: true })).toBeVisible();
      await expect(section).not.toContainText(peer.displayName);
      await confirmUnblock(page, privateList.blocks[0]!);
      await page.reload();
      await expect(section.getByText("No blocked accounts", { exact: true })).toBeVisible();
      expect((await listBlocks(peerPage)).blocks.map(({ id }) => id)).toEqual([reverse.block.id]);
      expect(await prisma.block.findUnique({ where: { id: reverse.block.id }, select: { blockerId: true, blockedId: true } })).toEqual({ blockerId: peer.id, blockedId: owner.id });
      await page.screenshot({ path: info.outputPath("blocked-accounts-empty-320-dark.png"), animations: "disabled" });

      // Removing both blocks still does not re-activate the connection or old chat.
      expect(await apiData(await peerPage.request.delete(appUrl("/api/blocks"), { headers: originHeaders, data: { blockId: reverse.block.id } })))
        .toEqual({ unblocked: true, blockId: reverse.block.id });
      expect(await prisma.connection.findUnique({ where: { id: connection.id }, select: { status: true, endedAt: true } })).toEqual(endedConnection);
      expect(await prisma.conversation.findUnique({ where: { id: conversationId }, select: { status: true } })).toEqual({ status: "ENDED" });
      expect(await prisma.message.findUnique({ where: { id: message.id }, select: { conversationId: true } })).toEqual({ conversationId });
      for (const actorPage of [page, peerPage]) {
        const connections = await apiData<{ connections: { id: string }[] }>(await actorPage.request.get(appUrl("/api/connections")));
        expect(connections.connections.some(({ id }) => id === connection.id)).toBe(false);
        const conversations = await apiData<{ conversations: { id: string }[] }>(await actorPage.request.get(appUrl("/api/conversations")));
        expect(conversations.conversations.some(({ id }) => id === conversationId)).toBe(false);
        const sent = await actorPage.request.post(appUrl(`/api/conversations/${conversationId}/messages`), {
          headers: originHeaders, data: { body: "The ended chat must remain unavailable.", clientMutationId: randomUUID() },
        });
        expect(sent.status()).toBe(404);
      }
      expect(errors).toEqual([]);
    } catch (error) {
      await page.screenshot({ path: info.outputPath("blocked-accounts-failure.png"), animations: "disabled", timeout: 3_000 }).catch(() => undefined);
      throw error;
    } finally {
      await peerContext.close();
      await page.close();
      await cleanup(prisma, ownedIds, conversationIds);
    }
  });
});
