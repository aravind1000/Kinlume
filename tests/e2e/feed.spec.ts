import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import type { SignalComment, SignalPost } from "../../src/domain/feed";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";

type Actor = { id: string; email: string; password: string };
async function actors(prisma: PrismaClient, ids: string[], count = 2): Promise<Actor[]> {
  const { hash } = await import("bcryptjs"); const password = "SignalsBrowser123!"; const passwordHash = await hash(password, 12);
  const marker = randomUUID(); const result: Actor[] = [];
  for (let index = 0; index < count; index++) {
    const email = `signals-browser-${marker}-${index}@nexus.test`; const now = new Date();
    const user = await prisma.user.create({ data: {
      email, passwordHash, referralCode: `SB-${marker}-${index}`, ...await currentLegalAcceptanceData(prisma),
      status: "ACTIVE", emailVerifiedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
      profile: { create: { firstName: index ? "Signals Reader" : "Signals Builder", lastName: marker.slice(0, 8), headline: "Building thoughtful, accessible collaborations", ageRange: "AGE_25_34", languages: ["English"], timezone: "Asia/Kolkata" } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } }, notificationSetting: { create: {} },
    } });
    ids.push(user.id); result.push({ id: user.id, email, password });
  }
  return result;
}
async function login(page: Page, testInfo: TestInfo, actor: Actor) {
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, actor.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: actor.email, password: actor.password }, headers: { origin: APP_ORIGIN, ...headers } });
  expect(response).toBeOK();
  const header = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="));
  const token = header?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Signals fixture login did not issue a session");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
  expect(await page.request.get(appUrl("/api/auth/session"))).toBeOK();
}
async function cleanup(prisma: PrismaClient, ids: string[]) {
  try {
    if (!ids.length) return;
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { targetUserId: { in: ids } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: ids } } });
    await prisma.aIRequest.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  } finally { await prisma.$disconnect(); }
}
function postCard(page: Page, id: string) { return page.locator(`article[data-post-id="${id}"]`); }
function commentCard(page: Page, id: string) { return page.locator(`article[data-comment-id="${id}"]`); }
async function mutation<T>(page: Page, path: string, method: string, action: () => Promise<void>): Promise<T> {
  const response = page.waitForResponse((result) => new URL(result.url()).pathname === path && result.request().method() === method);
  await action(); const result = await response; expect(result.ok(), `${method} ${path} returned ${result.status()}`).toBe(true);
  return ((await result.json()) as { data: T }).data;
}
async function createViaUi(page: Page, body: string, kind = "QUESTION") {
  await page.getByRole("button", { name: "Share something worth connecting over…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share a signal", exact: true });
  await dialog.getByRole("combobox", { name: "What are you sharing?", exact: true }).selectOption(kind);
  await dialog.getByRole("textbox", { name: "Post text", exact: true }).fill(body);
  await dialog.getByLabel("Topics", { exact: false }).fill("Engineering, Accessibility");
  const result = await mutation<{ post: SignalPost }>(page, "/api/posts", "POST", () => dialog.getByRole("button", { name: "Publish signal", exact: true }).click());
  await expect(dialog).toHaveCount(0); await expect(postCard(page, result.post.id)).toBeVisible(); return result.post;
}
async function createViaApi(page: Page, body: string, visibility: SignalPost["visibility"] = "PUBLIC") {
  return (await apiData<{ post: SignalPost }>(await page.request.post(appUrl("/api/posts"), { data: { body, kind: "BUILDING", visibility }, headers: { origin: APP_ORIGIN } }))).post;
}
async function menu(page: Page, card: Locator, action: string) {
  await card.getByRole("button", { name: "Post actions", exact: true }).click();
  await page.getByRole("menu", { name: "Post actions", exact: true }).getByRole("menuitem", { name: action, exact: true }).click();
}
async function geometry(page: Page, scope: Locator) {
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(scope); await expectNonOverlappingControls(scope);
}
async function target44(control: Locator) {
  const bounds = await control.boundingBox(); expect(bounds).not.toBeNull();
  const detail = await control.evaluate((element) => ({ label: element.getAttribute("aria-label") ?? element.textContent, minHeight: getComputedStyle(element).minHeight, pointerCoarse: matchMedia("(pointer: coarse)").matches, anyPointerCoarse: matchMedia("(any-pointer: coarse)").matches }));
  expect(bounds!.width, JSON.stringify(detail)).toBeGreaterThanOrEqual(44); expect(bounds!.height, JSON.stringify(detail)).toBeGreaterThanOrEqual(44);
}
async function fullyVisibleWithPixelRounding(control: Locator) {
  await expect(control).toBeVisible();
  await expect.poll(() => control.evaluate((element) => {
    const box = element.getBoundingClientRect(); let left = 0; let top = 0;
    let right = document.documentElement.clientWidth; let bottom = innerHeight;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent); const bounds = parent.getBoundingClientRect();
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) {
        left = Math.max(left, bounds.left + parent.clientLeft);
        right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth, bounds.right - parseFloat(style.borderRightWidth));
      }
      if (["auto", "scroll", "hidden", "clip"].includes(style.overflowY)) {
        top = Math.max(top, bounds.top + parent.clientTop);
        bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight, bounds.bottom - parseFloat(style.borderBottomWidth));
      }
    }
    return Math.max(0, left - box.left, top - box.top, box.right - right, box.bottom - bottom);
  }), { message: "The whole control must fit the viewport and each scroll clip, allowing at most one CSS pixel of scroll rounding." }).toBeLessThanOrEqual(1);
}

test.describe("real Kinlume Signals feed", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium" || process.env.NEXUS_E2E_MUTATIONS !== "1", "Signals mutations run once in the guarded Chromium environment.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Signals browser fixtures require the exact disposable nexus_test database.");
  });

  test("publishes, edits, filters and connects real people through likes, replies, saves and reposts", async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const owned: string[] = [];
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    const readerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    const ownerPage = await ownerContext.newPage(); const readerPage = await readerContext.newPage();
    ownerPage.setDefaultTimeout(12_000); readerPage.setDefaultTimeout(12_000);
    const errors: string[] = []; for (const page of [ownerPage, readerPage]) page.on("pageerror", (error) => errors.push(error.message));
    const ownerCsp = await installCspRecorder(ownerPage); const readerCsp = await installCspRecorder(readerPage);
    try {
      const [owner, reader] = await actors(prisma, owned); await login(ownerPage, testInfo, owner!); await login(readerPage, testInfo, reader!);
      await ownerPage.goto(appUrl("/feed"));
      const marker = `Signals browser ${randomUUID()}`;
      const post = await createViaUi(ownerPage, `${marker}: How can a small team make product research accessible?`);
      await menu(ownerPage, postCard(ownerPage, post.id), "Edit post");
      const editor = ownerPage.getByRole("dialog", { name: "Edit your signal", exact: true });
      const edited = `${marker}: Looking for a practical accessibility review of our first product prototype.`;
      await editor.getByRole("textbox", { name: "Post text", exact: true }).fill(edited);
      await editor.getByRole("combobox", { name: "What are you sharing?", exact: true }).selectOption("LOOKING_FOR");
      await mutation(ownerPage, `/api/posts/${post.id}`, "PATCH", () => editor.getByRole("button", { name: "Save changes", exact: true }).click());
      await expect(postCard(ownerPage, post.id)).toContainText(edited);
      await ownerPage.getByRole("combobox", { name: "Signal type", exact: true }).selectOption("MILESTONE");
      await expect(postCard(ownerPage, post.id)).toHaveCount(0);
      await ownerPage.getByRole("combobox", { name: "Signal type", exact: true }).selectOption("LOOKING_FOR");
      await ownerPage.getByRole("searchbox", { name: "Search signals", exact: true }).fill(marker);
      await expect(postCard(ownerPage, post.id)).toBeVisible();

      const privatePost = await createViaApi(ownerPage, `${marker} private research notes`, "PRIVATE");
      const connectionPost = await createViaApi(ownerPage, `${marker} connection-only collaboration notes`, "CONNECTIONS_ONLY");
      for (const hidden of [privatePost, connectionPost]) {
        await readerPage.goto(appUrl(`/feed/${hidden.id}`));
        await expect(readerPage.getByRole("heading", { name: "This signal isn't available.", exact: true })).toBeVisible();
        await expect(readerPage.locator("#main-content")).not.toContainText(hidden.sanitizedBody);
      }
      await readerPage.goto(appUrl(`/feed/${post.id}`)); const card = postCard(readerPage, post.id);
      await expect(card).toContainText(edited);
      await mutation(readerPage, `/api/posts/${post.id}/reaction`, "PUT", () => card.getByRole("button", { name: "Like post", exact: true }).click());
      await expect(card.getByRole("button", { name: "Like post", exact: true })).toHaveAttribute("aria-pressed", "true");
      await mutation(readerPage, `/api/posts/${post.id}/save`, "PUT", () => card.getByRole("button", { name: "Save post", exact: true }).click());
      await readerPage.reload(); await expect(card.getByRole("button", { name: "Unsave post", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByRole("button", { name: "Like post", exact: true })).toHaveAttribute("aria-pressed", "true");
      const comments = card.getByRole("region", { name: "Comments", exact: true });
      await comments.getByRole("textbox", { name: "Write a comment", exact: true }).fill("I can review keyboard navigation and share a focused checklist.");
      const comment = (await mutation<{ comment: SignalComment }>(readerPage, `/api/posts/${post.id}/comments`, "POST", () => comments.getByRole("button", { name: "Comment", exact: true }).click())).comment;
      const contribution = commentCard(readerPage, comment.id); await expect(contribution).toContainText(comment.sanitizedBody);
      await mutation(readerPage, `/api/post-comments/${comment.id}/reaction`, "PUT", () => contribution.getByRole("button", { name: "Like comment", exact: true }).click());
      await contribution.getByRole("button", { name: "Reply", exact: true }).click();
      const replies = contribution.getByRole("region", { name: "Replies", exact: true });
      await replies.getByRole("textbox", { name: "Write a reply", exact: true }).fill("The first step is agreeing on the one user journey to test.");
      const reply = (await mutation<{ comment: SignalComment }>(readerPage, `/api/posts/${post.id}/comments`, "POST", () => replies.getByRole("button", { name: "Reply", exact: true }).click())).comment;
      await expect(commentCard(readerPage, reply.id)).toContainText(reply.sanitizedBody);
      expect((await prisma.postComment.findUniqueOrThrow({ where: { id: reply.id } })).parentId).toBe(comment.id);

      await card.getByRole("button", { name: "Share post", exact: true }).click();
      await readerPage.getByRole("menuitem", { name: "Repost to your network", exact: true }).click();
      const repostDialog = readerPage.getByRole("dialog", { name: "Pass the signal on", exact: true });
      await repostDialog.getByRole("textbox", { name: "Your perspective", exact: false }).fill("Useful context for accessibility-minded collaborators.");
      const repost = (await mutation<{ post: SignalPost }>(readerPage, `/api/posts/${post.id}/repost`, "POST", () => repostDialog.getByRole("button", { name: "Repost signal", exact: true }).click())).post;
      expect(repost.original?.id).toBe(post.id);
      await card.getByRole("button", { name: "I can help", exact: true }).click();
      const help = readerPage.getByRole("dialog", { name: "Offer something useful", exact: true });
      await help.getByRole("textbox", { name: "How could you help each other?", exact: true }).fill("I can review keyboard interactions in your prototype and help prioritize practical accessibility improvements.");
      const request = (await mutation<{ request: { id: string } }>(readerPage, "/api/connections", "POST", () => help.getByRole("button", { name: "Send connection request", exact: true }).click())).request;
      await expect(card.getByRole("link", { name: "Request pending", exact: true })).toBeVisible();
      expect(await prisma.conversation.count({ where: { AND: [{ participants: { some: { userId: owner!.id } } }, { participants: { some: { userId: reader!.id } } }] } })).toBe(0);
      expect(await ownerPage.request.post(appUrl(`/api/connections/requests/${request.id}/accept`), { headers: { origin: APP_ORIGIN } })).toBeOK();
      await readerPage.goto(appUrl(`/feed/${connectionPost.id}`)); await expect(postCard(readerPage, connectionPost.id)).toContainText(connectionPost.sanitizedBody);
      await readerPage.goto(appUrl("/feed"));
      await readerPage.getByRole("navigation", { name: "Feed views", exact: true }).getByRole("button", { name: "Saved", exact: true }).click();
      await expect(postCard(readerPage, post.id)).toBeVisible();
      await mutation(readerPage, `/api/posts/${post.id}/save`, "DELETE", () => postCard(readerPage, post.id).getByRole("button", { name: "Unsave post", exact: true }).click());
      await expect(postCard(readerPage, post.id)).toHaveCount(0);

      // Revoking an original's public audience removes its repost for others.
      expect(await ownerPage.request.patch(appUrl(`/api/posts/${post.id}`), { data: { visibility: "PRIVATE" }, headers: { origin: APP_ORIGIN } })).toBeOK();
      await readerPage.goto(appUrl(`/feed/${repost.id}`));
      await expect(readerPage.getByRole("heading", { name: "This signal isn't available.", exact: true })).toBeVisible();
      await expect(readerPage.locator("#main-content")).not.toContainText(edited);
      await ownerPage.goto(appUrl(`/feed/${post.id}`)); await menu(ownerPage, postCard(ownerPage, post.id), "Delete post");
      const remove = ownerPage.getByRole("dialog", { name: "Delete this post?", exact: true });
      await mutation(ownerPage, `/api/posts/${post.id}`, "DELETE", () => remove.getByRole("button", { name: "Confirm delete post", exact: true }).click());
      await expect(postCard(ownerPage, post.id)).toHaveCount(0);
      expect(await prisma.post.count({ where: { id: { in: [post.id, repost.id] } } })).toBe(0);
      expect(await prisma.postComment.count({ where: { postId: post.id } })).toBe(0);
      expect(errors).toEqual([]); expect(ownerCsp).toEqual([]); expect(readerCsp).toEqual([]);
    } catch (error) {
      for (const [label, page] of [["owner", ownerPage], ["reader", readerPage]] as const) {
        if (page.isClosed()) continue;
        await testInfo.attach(`feed-${label}-failure-accessibility`, { body: await page.locator("body").ariaSnapshot(), contentType: "text/plain" }).catch(() => undefined);
        await page.screenshot({ path: testInfo.outputPath(`feed-${label}-failure.png`), fullPage: true }).catch(() => undefined);
      }
      throw error;
    } finally { await ownerContext.close(); await readerContext.close(); await cleanup(prisma, owned); }
  });

  test("long signals, action menus and unsent drafts reflow at 320, 820 and 1440 in both themes", async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const owned: string[] = [];
    const context = await browser.newContext({ viewport: { width: 320, height: 740 }, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage(); page.setDefaultTimeout(12_000);
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page);
    try {
      const [owner] = await actors(prisma, owned, 1); await login(page, testInfo, owner!);
      const token = "accessible_research_reference_".repeat(12);
      const post = await createViaApi(page, `Building an accessible collaboration workflow.\nhttps://example.org/research/${token}\nWhat would you test first?`);
      await page.goto(appUrl(`/feed/${post.id}`)); const card = postCard(page, post.id); await expect(card).toBeVisible();
      await card.getByRole("textbox", { name: "Write a comment", exact: true }).fill("An unsent comment remains available while I resize the workspace.");
      for (const viewport of [{ width: 320, height: 740 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        for (const theme of ["light", "dark"] as const) {
          await selectApplicationTheme(page, theme);
          await geometry(page, page.locator("#main-content"));
          for (const label of ["Like post", "Save post", "Share post"]) await target44(card.getByRole("button", { name: label, exact: true }));
          await expect(card.getByRole("textbox", { name: "Write a comment", exact: true })).toHaveValue("An unsent comment remains available while I resize the workspace.");
          const trigger = card.getByRole("button", { name: "Post actions", exact: true });
          await trigger.scrollIntoViewIfNeeded(); await trigger.click();
          const actions = page.getByRole("menu", { name: "Post actions", exact: true });
          await expect(actions).toBeVisible(); await expect(actions).toBeInViewport({ ratio: 1 });
          await expectControlsWithinViewport(actions); await expectNonOverlappingControls(actions);
          const anchor = await trigger.boundingBox(); const popup = await actions.boundingBox(); expect(anchor).not.toBeNull(); expect(popup).not.toBeNull();
          expect(popup!.width).toBeLessThanOrEqual(viewport.width - 16);
          const gap = Math.min(Math.abs(popup!.y - anchor!.y - anchor!.height), Math.abs(anchor!.y - popup!.y - popup!.height));
          expect(gap).toBeLessThanOrEqual(12);
          await target44(actions.getByRole("menuitem", { name: "Edit post", exact: true }));
          await page.keyboard.press("Escape"); await expect(actions).toHaveCount(0); await expect(trigger).toBeFocused();
          await card.locator("footer").scrollIntoViewIfNeeded(); await geometry(page, card.locator("footer"));
        }
      }
      await page.goto(appUrl("/feed")); await page.getByRole("button", { name: "Share something worth connecting over…", exact: true }).click();
      const composer = page.getByRole("dialog", { name: "Share a signal", exact: true });
      const draft = `An unsent draft ${token}`; await composer.getByRole("textbox", { name: "Post text", exact: true }).fill(draft);
      for (const viewport of [{ width: 320, height: 568 }, { width: 667, height: 375 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        await expect(composer).toBeInViewport({ ratio: 1 }); await expectControlsWithinViewport(composer);
        const input = composer.getByRole("textbox", { name: "Post text", exact: true }); await expect(input).toHaveValue(draft);
        expect(await input.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
        const publish = composer.getByRole("button", { name: "Publish signal", exact: true }); await publish.scrollIntoViewIfNeeded(); await fullyVisibleWithPixelRounding(publish); await target44(publish);
      }
      await composer.getByRole("button", { name: "Cancel", exact: true }).click(); await expect(composer).toHaveCount(0);
      expect(await prisma.post.count({ where: { authorId: owner!.id } })).toBe(1);
      expect(await prisma.postComment.count({ where: { authorId: owner!.id } })).toBe(0);
      // Chromium's full-page screenshot currently resets pointer emulation.
      // Capture only after every coarse-pointer geometry assertion has run.
      await page.goto(appUrl(`/feed/${post.id}`)); await expect(postCard(page, post.id)).toBeVisible();
      for (const shot of [{ width: 320, height: 740, theme: "light", name: "feed-mobile.png" }, { width: 1440, height: 900, theme: "dark", name: "feed-desktop-dark.png" }] as const) {
        await page.setViewportSize({ width: shot.width, height: shot.height }); await selectApplicationTheme(page, shot.theme);
        await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); window.scrollTo({ top: 0, behavior: "instant" }); });
        await page.screenshot({ path: testInfo.outputPath(shot.name), fullPage: true });
      }
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) {
      if (!page.isClosed()) {
        const geometry = await page.evaluate(() => {
          const button = [...document.querySelectorAll("button")].find((element) => element.textContent?.includes("Publish signal"));
          const ancestors = []; for (let element: HTMLElement | null = button ?? null; element; element = element.parentElement) {
            const rect = element.getBoundingClientRect(); const style = getComputedStyle(element);
            ancestors.push({ tag: element.tagName, className: element.className, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height, scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, overflow: style.overflow, paddingBottom: style.paddingBottom, borderBottom: style.borderBottomWidth });
          }
          return { viewport: { width: innerWidth, height: innerHeight }, ancestors };
        });
        console.info("Signals composer failure geometry", JSON.stringify(geometry));
        await testInfo.attach("feed-responsive-failure-geometry", { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
        await page.screenshot({ path: testInfo.outputPath("feed-responsive-failure.png"), fullPage: true }).catch(() => undefined);
      }
      throw error;
    } finally { await context.close(); await cleanup(prisma, owned); }
  });

  test("uploads a real photo, displays its description and enforces audience revocation on the image bytes", async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const owned: string[] = [];
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    const readerContext = await browser.newContext({ viewport: { width: 820, height: 1180 }, reducedMotion: "reduce" });
    const ownerPage = await ownerContext.newPage(); const readerPage = await readerContext.newPage(); ownerPage.setDefaultTimeout(12_000); readerPage.setDefaultTimeout(12_000);
    const csp = await installCspRecorder(ownerPage); const errors: string[] = []; ownerPage.on("pageerror", (error) => errors.push(error.message));
    try {
      const [owner, reader] = await actors(prisma, owned); await login(ownerPage, testInfo, owner!); await login(readerPage, testInfo, reader!);
      await ownerPage.goto(appUrl("/feed")); await ownerPage.getByRole("button", { name: "I'm building", exact: true }).click();
      const composer = ownerPage.getByRole("dialog", { name: "Share a signal", exact: true });
      await composer.getByRole("textbox", { name: "Post text", exact: true }).fill("Sharing our first prototype sketch to invite useful feedback.");
      const sharp = (await import("sharp")).default;
      const image = await sharp({ create: { width: 240, height: 160, channels: 3, background: "#537ca8" } }).png().toBuffer();
      const upload = ownerPage.waitForResponse((response) => new URL(response.url()).pathname === "/api/feed/images" && response.request().method() === "POST");
      await composer.getByLabel("Attach photos", { exact: true }).setInputFiles({ name: "prototype.png", mimeType: "image/png", buffer: image });
      expect((await upload).ok()).toBe(true);
      await composer.getByRole("textbox", { name: "Description for photo 1", exact: true }).fill("Blue prototype sketch for an accessible research workflow");
      await composer.screenshot({ path: testInfo.outputPath("feed-photo-composer.png") });
      const post = (await mutation<{ post: SignalPost }>(ownerPage, "/api/posts", "POST", () => composer.getByRole("button", { name: "Publish signal", exact: true }).click())).post;
      expect(post.images).toHaveLength(1); const photo = post.images[0]!;
      expect(photo.mimeType).toBe("image/webp"); expect(photo.url).toBe(`/api/feed/images/${photo.id}`);
      const ownerPhoto = postCard(ownerPage, post.id).getByRole("img", { name: photo.altText, exact: true });
      await ownerPhoto.scrollIntoViewIfNeeded(); await expect(ownerPhoto).toBeVisible();
      await expect.poll(() => ownerPhoto.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      await postCard(ownerPage, post.id).getByRole("button", { name: "Open photo 1", exact: true }).click();
      const lightbox = ownerPage.getByRole("dialog", { name: "Photo 1 of 1", exact: true });
      await expect(lightbox.getByRole("img", { name: photo.altText, exact: true })).toBeVisible();
      await geometry(ownerPage, lightbox); await ownerPage.keyboard.press("Escape"); await expect(lightbox).toHaveCount(0);
      await readerPage.goto(appUrl(`/feed/${post.id}`));
      await expect(postCard(readerPage, post.id).getByRole("img", { name: photo.altText, exact: true })).toBeVisible();
      const bytes = await readerPage.request.get(appUrl(photo.url)); expect(bytes).toBeOK();
      expect(bytes.headers()["content-type"]).toContain("image/webp"); expect(bytes.headers()["cache-control"]).toContain("no-store");
      expect(await ownerPage.request.patch(appUrl(`/api/posts/${post.id}`), { data: { visibility: "PRIVATE" }, headers: { origin: APP_ORIGIN } })).toBeOK();
      expect((await readerPage.request.get(appUrl(photo.url))).status()).toBe(404);
      await readerPage.reload(); await expect(readerPage.getByRole("heading", { name: "This signal isn't available.", exact: true })).toBeVisible();
      await expect(readerPage.getByRole("img", { name: photo.altText, exact: true })).toHaveCount(0);
      await ownerPage.goto(appUrl(`/feed/${post.id}`)); await menu(ownerPage, postCard(ownerPage, post.id), "Edit post");
      const editor = ownerPage.getByRole("dialog", { name: "Edit your signal", exact: true });
      await editor.getByRole("button", { name: "Remove photo 1", exact: true }).click();
      await mutation(ownerPage, `/api/posts/${post.id}`, "PATCH", () => editor.getByRole("button", { name: "Save changes", exact: true }).click());
      await expect(postCard(ownerPage, post.id).getByRole("button", { name: "Open photo 1", exact: true })).toHaveCount(0);
      expect((await ownerPage.request.get(appUrl(photo.url))).status()).toBe(404);
      expect(await prisma.storageObject.findUnique({ where: { id: photo.id }, select: { status: true } })).toMatchObject({ status: "DELETE_PENDING" });
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } finally { await ownerContext.close(); await readerContext.close(); await cleanup(prisma, owned); }
  });
});
