import { expect, test, type Page, type Response } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { APP_ORIGIN, apiData, appUrl, loginViaApi } from "./support/nexus";

const headers = { origin: APP_ORIGIN };
const sizes = [
  { width: 1440, height: 1000 }, { width: 1100, height: 900 }, { width: 1024, height: 768 },
  { width: 768, height: 1024 }, { width: 640, height: 850 }, { width: 390, height: 844 }, { width: 320, height: 800 },
];

async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Circle request returned HTTP ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}

async function waitForCircle(page: Page, name: string) {
  await expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Discussions", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".circle-detail-page .loading-state")).toHaveCount(0);
}

async function motionSettled(page: Page) {
  await expect.poll(() => page.locator(".circle-detail-page").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  )).toBe(0);
}

async function compactGeometry(page: Page, width: number) {
  const geometry = await page.locator(".circle-detail-page").evaluate((element) => {
    const heading = element.querySelector<HTMLElement>(".circle-detail-header");
    const header = heading?.getBoundingClientRect();
    const cards = Array.from(element.querySelectorAll<HTMLElement>(".circle-post-card")).map((card) => {
      const bounds = card.getBoundingClientRect();
      return { top: bounds.top, bottom: bounds.bottom, height: bounds.height, left: bounds.left, right: bounds.right };
    });
    return { headerHeight: header?.height, cards };
  });
  expect(geometry.headerHeight, "The Circle identity should have a compact dedicated header").toBeDefined();
  expect(geometry.headerHeight!).toBeLessThanOrEqual(width < 640 ? 320 : 230);
  expect(geometry.cards).toHaveLength(3);
  for (const [index, card] of geometry.cards.entries()) {
    expect(card.height, "Collapsed discussions should not become oversized panels").toBeLessThanOrEqual(380);
    expect(card.left).toBeGreaterThanOrEqual(0);
    expect(card.right).toBeLessThanOrEqual(width + 1);
    const previous = geometry.cards[index - 1];
    if (previous) expect(previous.bottom, "Discussion rows must not overlap").toBeLessThanOrEqual(card.top + 1);
  }
}

test.describe("compact Circle interior", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit viewport coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Circle content requires an explicitly opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Circle interior journeys must use exactly the disposable nexus_test database.");
  });

  test("real discussions and community tabs stay compact at seven widths in both themes", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "founder", testInfo);
    const name = `Practical Engineering and Product Learning ${crypto.randomUUID().slice(0, 8)}`;
    const rules = "Respect every contributor and never share private customer information.";
    const description = "A focused community for product builders to exchange practical reviews, useful questions and lessons from collaborative work.";
    const created = await apiData<{ circle: { id: string } }>(await page.request.post(appUrl("/api/circles"), { headers, data: { name, description, category: "Engineering", rules, visibility: "PUBLIC", tags: ["Engineering", "Product", "Mentoring"] } }));
    const id = created.circle.id;
    const posts: { id: string; title: string; body: string }[] = [];
    for (const [title, body] of [
      ["Reviewing onboarding together", "What can make the first contribution easier? Share a specific onboarding improvement that helped your team."],
      ["Our next practical discussion", "Bring one clear problem and the context others need to help. We will share lessons from useful product reviews."],
      ["Detailed notes for thoughtful reviews", Array.from({ length: 18 }, (_, index) => `Review note ${index + 1}: explain the goal, share a practical observation, and suggest a clear next step for the contributor.`).join("\n\n")],
    ]) {
      const result = await apiData<{ post: { id: string } }>(await page.request.post(appUrl(`/api/circles/${id}/posts`), { headers, data: { type: "DISCUSSION", title, body } }));
      posts.push({ id: result.post.id, title: title!, body: body! });
    }
    await page.goto(appUrl(`/circles/${id}`));
    await waitForCircle(page, name);
    for (const post of posts) {
      const card = page.locator(`.circle-post-card[data-post-id="${post.id}"]`);
      await expect(card).toContainText(post.title);
      await expect(card.getByRole("button", { name: "Comments (0)", exact: true })).toBeVisible();
    }
    for (const theme of ["light", "dark"] as const) {
      await selectApplicationTheme(page, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const viewport of sizes) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.mouse.move(0, 0);
        await motionSettled(page);
        await compactGeometry(page, viewport.width);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator(".circle-detail-page"));
        await expectNonOverlappingControls(page.locator(".circle-detail-page"));
        await expectAccessibleSmoke(page);
        await expectTextContrast(page.getByRole("heading", { name, level: 1, exact: true }));
        await expectTextContrast(page.getByRole("tab", { name: "Discussions", exact: true }));
        if ([1440, 768, 390, 320].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`circle-interior-${theme}-${viewport.width}.png`) });
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await motionSettled(page);
    const longPost = page.locator(`.circle-post-card[data-post-id="${posts[2]!.id}"]`);
    await expect(longPost).toHaveCSS("animation-name", "none");
    expect(await longPost.evaluate((element) => getComputedStyle(element).transitionDuration.split(",").every((duration) => Number.parseFloat(duration) <= 0.0001)), "Reduced motion must eliminate visible transition duration").toBe(true);
    const collapsed = await longPost.boundingBox();
    await longPost.getByRole("button", { name: "Show more", exact: true }).click();
    await expect(longPost.getByRole("button", { name: "Show less", exact: true })).toBeVisible();
    await expect(longPost).toContainText("Review note 18:");
    const expanded = await longPost.boundingBox();
    expect(expanded!.height, "Long discussions must remain fully readable on demand").toBeGreaterThan(collapsed!.height + 100);
    await longPost.getByRole("button", { name: "Show less", exact: true }).click();

    const discussion = page.getByRole("tab", { name: "Discussions", exact: true });
    await discussion.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "About", exact: true })).toBeFocused();
    await expect(page.getByRole("tabpanel", { name: "About", exact: true })).toBeVisible();
    await expect(page.getByRole("tabpanel", { name: "About", exact: true })).toContainText(description);
    await expect(page.getByText(rules, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Leave Circle", exact: true })).toHaveCount(0);
    for (const theme of ["light", "dark"] as const) {
      await selectApplicationTheme(page, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
        for (const tab of ["About", "Members", "Manage"] as const) {
          const selector = page.getByRole("tab", { name: tab, exact: true });
          await selector.click();
          const panel = page.getByRole("tabpanel", { name: tab, exact: true });
          await expect(panel).toBeVisible();
          await expect(selector).toHaveAttribute("aria-selected", "true");
          if (tab === "About") {
            await expect(panel).toContainText(description);
            await expect(panel).toContainText(rules);
          } else if (tab === "Members") {
            await expect(panel.getByRole("textbox", { name: "Search displayed members", exact: true })).toBeVisible();
            await expect(panel.getByRole("link").first()).toBeVisible();
          } else {
            await expect(panel.getByRole("textbox", { name: "Member email or user ID", exact: true })).toBeVisible();
            await expect(panel.locator(".loading-state")).toHaveCount(0);
            await expect(panel.getByRole("link").first()).toBeVisible();
          }
          await page.evaluate(() => window.scrollTo(0, 0));
          await motionSettled(page);
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(page.locator(".circle-detail-page"));
          await expectNonOverlappingControls(page.locator(".circle-detail-page"));
          await expectAccessibleSmoke(page);
          await expectTextContrast(selector);
          if ((theme === "light" && width === 1440) || (theme === "dark" && width === 390)) await page.screenshot({ path: testInfo.outputPath(`circle-interior-${theme}-${width}-${tab.toLowerCase()}.png`) });
        }
      }
    }
    await page.getByRole("tab", { name: "Discussions", exact: true }).click();
    const discussions = page.getByRole("tabpanel", { name: "Discussions", exact: true });
    await discussions.locator("details > summary").filter({ hasText: "Discussion brief" }).click();
    const summaryResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/circles/${id}/summary` && response.request().method() === "POST");
    await discussions.getByRole("button", { name: "Generate summary", exact: true }).click();
    const summary = await responseData<{ summary: { summary: string; themes: string[] } }>(await summaryResponse);
    expect(summary.summary.summary.trim(), "The real Circle endpoint must return a nonempty discussion summary").not.toBe("");
    await expect(discussions.getByRole("status")).toContainText(summary.summary.summary);
    for (const theme of new Set(summary.summary.themes)) await expect(discussions.getByRole("status").getByText(theme, { exact: true })).toBeVisible();
    await expect(discussions.getByRole("button", { name: "Refresh summary", exact: true })).toBeEnabled();
    await expectNoHorizontalOverflow(page);
    await expectControlsWithinViewport(discussions);
    await expectNonOverlappingControls(discussions);
    await discussions.locator("details").filter({ has: page.getByRole("button", { name: "Refresh summary", exact: true }) }).screenshot({ path: testInfo.outputPath("circle-interior-mobile-grounded-summary.png") });
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("mobile owners publish, invite privately, and members comment and leave with consent", async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const memberContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const owner = await ownerContext.newPage();
    const member = await memberContext.newPage();
    const errors: string[] = [];
    owner.on("pageerror", (error) => errors.push(error.message));
    member.on("pageerror", (error) => errors.push(error.message));
    const ownerCsp = await installCspRecorder(owner);
    const memberCsp = await installCspRecorder(member);
    try {
      const ownerIdentity = await loginViaApi(owner, "creator", testInfo);
      const memberIdentity = await loginViaApi(member, "mentor", testInfo);
      const name = `Private Review Room ${crypto.randomUUID().slice(0, 8)}`;
      const rules = "Keep project discussions private and give constructive, useful feedback.";
      const created = await apiData<{ circle: { id: string } }>(await owner.request.post(appUrl("/api/circles"), { headers, data: { name, rules, description: "A private room for product creators and mentors to share practical reviews.", visibility: "INVITE_ONLY", category: "Product", tags: ["Mentoring"] } }));
      const id = created.circle.id;
      await owner.goto(appUrl(`/circles/${id}`));
      await waitForCircle(owner, name);
      const trigger = owner.getByRole("button", { name: "Start discussion", exact: true });
      await trigger.focus();
      await owner.keyboard.press("Enter");
      let editor = owner.getByRole("dialog", { name: "Start a discussion", exact: true });
      await expect(editor.getByRole("textbox", { name: "Title (optional)", exact: true })).toBeFocused();
      await expectControlsWithinViewport(editor);
      await expectNonOverlappingControls(editor);
      await owner.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.click();
      editor = owner.getByRole("dialog", { name: "Start a discussion", exact: true });
      const privateText = "Which onboarding question would help us understand what new contributors need?";
      await editor.getByRole("textbox", { name: "Title (optional)", exact: true }).fill("A useful first review");
      await editor.getByRole("textbox", { name: "Discussion", exact: true }).fill(privateText);
      const postedResponse = owner.waitForResponse((response) => new URL(response.url()).pathname === `/api/circles/${id}/posts` && response.request().method() === "POST");
      await editor.getByRole("button", { name: "Publish", exact: true }).click();
      const posted = await responseData<{ post: { id: string } }>(await postedResponse);
      await expect(editor).toHaveCount(0);
      await expect(owner.locator(`.circle-post-card[data-post-id="${posted.post.id}"]`)).toContainText(privateText);
      await owner.getByRole("tab", { name: "Manage", exact: true }).click();
      await owner.getByRole("textbox", { name: "Member email or user ID", exact: true }).fill(memberIdentity.email);
      const invitationResponse = owner.waitForResponse((response) => new URL(response.url()).pathname === `/api/circles/${id}/members` && response.request().method() === "POST");
      await owner.getByRole("button", { name: "Invite member", exact: true }).click();
      expect((await invitationResponse).ok()).toBe(true);
      await expect(owner.getByText("Invitation pending", { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(owner);
      await expectControlsWithinViewport(owner.locator(".circle-detail-page"));

      await member.goto(appUrl(`/circles/${id}`));
      await expect(member.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
      await expect(member.getByText(rules, { exact: true })).toBeVisible();
      await expect(member.getByText(privateText, { exact: true })).toHaveCount(0);
      await expect(member.getByRole("tab", { name: "Members", exact: true })).toHaveCount(0);
      await expect(member.getByRole("button", { name: "Start discussion", exact: true })).toHaveCount(0);
      await member.screenshot({ path: testInfo.outputPath("circle-interior-private-invitation.png") });
      const acceptance = member.waitForResponse((response) => new URL(response.url()).pathname === `/api/circles/${id}/invitation` && response.request().method() === "POST");
      await member.getByRole("button", { name: "Accept invitation", exact: true }).click();
      expect((await acceptance).ok()).toBe(true);
      await waitForCircle(member, name);
      const postCard = member.locator(`.circle-post-card[data-post-id="${posted.post.id}"]`);
      await expect(postCard).toContainText(privateText);
      await expect(member.getByRole("tab", { name: "Manage", exact: true })).toHaveCount(0);
      await postCard.getByRole("button", { name: "Comments (0)", exact: true }).click();
      const comment = "Ask what they tried first and where they needed a clearer explanation.";
      await postCard.getByRole("textbox", { name: "Your comment", exact: true }).fill(comment);
      const commented = member.waitForResponse((response) => new URL(response.url()).pathname === `/api/circle-posts/${posted.post.id}/comments` && response.request().method() === "POST");
      await postCard.getByRole("button", { name: "Post comment", exact: true }).click();
      expect((await commented).ok()).toBe(true);
      await expect(postCard.getByText(comment, { exact: true })).toBeVisible();
      await expect(postCard.getByRole("textbox", { name: "Your comment", exact: true })).toHaveValue("");
      await postCard.getByRole("button", { name: "Hide comments", exact: true }).click();
      await expect(postCard.getByRole("button", { name: "Comments (1)", exact: true })).toBeVisible();
      await member.reload();
      await waitForCircle(member, name);
      await postCard.getByRole("button", { name: "Comments (1)", exact: true }).click();
      await expect(postCard.getByText(comment, { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(member);
      await expectControlsWithinViewport(member.locator(".circle-detail-page"));
      await member.screenshot({ path: testInfo.outputPath("circle-interior-mobile-comment.png") });
      await member.getByRole("tab", { name: "Members", exact: true }).click();
      await expect(member.getByRole("tabpanel", { name: "Members", exact: true }).locator(`a[href="/profile/${ownerIdentity.id}"]`)).toBeVisible();
      await member.getByRole("tab", { name: "About", exact: true }).click();
      await member.getByRole("button", { name: "Leave Circle", exact: true }).click();
      let confirmation = member.getByRole("dialog");
      await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(confirmation).toHaveCount(0);
      await member.getByRole("button", { name: "Leave Circle", exact: true }).click();
      confirmation = member.getByRole("dialog");
      const leaving = member.waitForResponse((response) => new URL(response.url()).pathname === `/api/circles/${id}/join` && response.request().method() === "DELETE");
      await confirmation.getByRole("button", { name: "Confirm leave Circle", exact: true }).click();
      const left = await responseData<{ member: { status: string } }>(await leaving);
      expect(left.member.status).toBe("LEFT");
      await expect(member.getByText(privateText, { exact: true })).toHaveCount(0);
      const denied = await member.request.get(appUrl(`/api/circles/${id}/posts`));
      expect(denied.status(), "Leaving must revoke private discussion access").toBe(404);
      expect(errors).toEqual([]);
      expect(ownerCsp).toEqual([]);
      expect(memberCsp).toEqual([]);
    } finally {
      await ownerContext.close();
      await memberContext.close();
    }
  });
});
