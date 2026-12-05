import { expect, test, type Locator, type Page, type Response } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { APP_ORIGIN, apiData, appUrl, loginViaApi } from "./support/nexus";

async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Discussion request failed with HTTP ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}
function postCard(page: Page, id: string) { return page.locator(`.circle-post-card[data-post-id="${id}"]`); }
function commentRow(page: Page, id: string) { return page.locator(`[data-comment-id="${id}"]`); }
async function openActions(scope: Locator, type: "Post" | "Comment") {
  const summary = scope.locator(`summary[aria-label="${type} actions"]`).first();
  if (!await summary.evaluate((element) => element.parentElement?.hasAttribute("open"))) await summary.click();
}
function waitMutation(page: Page, pathname: string, method: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === pathname && response.request().method() === method);
}

test.describe("useful Circle discussion and comment features", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This mutation journey covers desktop and mobile in one owned browser run.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires the explicitly enabled disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Circle discussion mutations require the exact disposable nexus_test database.");
  });

  test("desktop owners and mobile members use persisted questions, threads, saves and moderation controls", async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
    const memberContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const owner = await ownerContext.newPage();
    const member = await memberContext.newPage();
    const errors: string[] = [];
    owner.on("pageerror", (error) => errors.push(error.message));
    member.on("pageerror", (error) => errors.push(error.message));
    const ownerCsp = await installCspRecorder(owner);
    const memberCsp = await installCspRecorder(member);
    try {
      await loginViaApi(owner, "designer", testInfo);
      await loginViaApi(member, "engineer", testInfo);
      const name = `Useful Discussions ${crypto.randomUUID().slice(0, 8)}`;
      const created = await apiData<{ circle: { id: string } }>(await owner.request.post(appUrl("/api/circles"), { headers: { origin: APP_ORIGIN }, data: { name, description: "Product designers and engineers sharing useful questions, practical answers and progress.", rules: "Be specific, be constructive and protect private details.", category: "Product", visibility: "PUBLIC", tags: ["Product", "Engineering"] } }));
      const circleId = created.circle.id;
      await owner.goto(appUrl(`/circles/${circleId}`));
      await owner.getByRole("button", { name: "Start discussion", exact: true }).click();
      let editor = owner.getByRole("dialog", { name: "Start a discussion", exact: true });
      await editor.getByRole("combobox", { name: "Post type", exact: true }).selectOption("QUESTION");
      await editor.getByRole("textbox", { name: "Title (optional)", exact: true }).fill("How do we improve the first contribution?");
      await editor.getByRole("textbox", { name: "Discussion", exact: true }).fill("What practical onboarding improvement helped new contributors on your team?");
      const posting = waitMutation(owner, `/api/circles/${circleId}/posts`, "POST");
      await editor.getByRole("button", { name: "Publish", exact: true }).click();
      const published = await responseData<{ post: { id: string } }>(await posting);
      const postId = published.post.id;
      await expect(editor).toHaveCount(0);
      await expect(postCard(owner, postId)).toContainText("How do we improve the first contribution?");

      await member.goto(appUrl(`/circles/${circleId}`));
      const joining = waitMutation(member, `/api/circles/${circleId}/join`, "POST");
      await member.getByRole("button", { name: "Join Circle", exact: true }).click();
      expect((await joining).ok()).toBe(true);
      await expect(member.getByRole("button", { name: "Start discussion", exact: true })).toBeVisible();
      await expect(postCard(member, postId)).toBeVisible();
      const reacting = waitMutation(member, `/api/circle-posts/${postId}/reaction`, "PUT");
      await postCard(member, postId).getByRole("button", { name: /^Helpful(?:\s|$)/u }).first().click();
      expect(await responseData(await reacting)).toMatchObject({ reaction: { count: 1, active: true } });
      const saving = waitMutation(member, `/api/circle-posts/${postId}/save`, "PUT");
      await postCard(member, postId).getByRole("button", { name: "Save post", exact: true }).click();
      expect(await responseData(await saving)).toMatchObject({ saved: true });
      await member.getByRole("combobox", { name: "Discussion view", exact: true }).selectOption("saved");
      await expect(postCard(member, postId)).toBeVisible();
      await member.reload();
      await member.getByRole("combobox", { name: "Discussion view", exact: true }).selectOption("saved");
      await expect(postCard(member, postId)).toBeVisible();
      await expect(postCard(member, postId).getByRole("button", { name: /^Helpful(?:\s|$)/u }).first()).toHaveAttribute("aria-pressed", "true");
      await expect(postCard(member, postId).getByRole("button", { name: "Saved post", exact: true })).toHaveAttribute("aria-pressed", "true");
      const unsaving = waitMutation(member, `/api/circle-posts/${postId}/save`, "PUT");
      await postCard(member, postId).getByRole("button", { name: "Saved post", exact: true }).click();
      expect(await responseData(await unsaving)).toMatchObject({ saved: false });
      await expect(postCard(member, postId)).toHaveCount(0);
      await member.getByRole("combobox", { name: "Discussion view", exact: true }).selectOption("all");
      await expect(postCard(member, postId)).toBeVisible();

      await postCard(member, postId).getByRole("button", { name: "Comments (0)", exact: true }).click();
      const commentBody = "A short example task and a named reviewer help a new contributor start confidently.";
      await postCard(member, postId).getByRole("textbox", { name: "Your comment", exact: true }).fill(commentBody);
      const commenting = waitMutation(member, `/api/circle-posts/${postId}/comments`, "POST");
      await postCard(member, postId).getByRole("button", { name: "Post comment", exact: true }).click();
      const comment = await responseData<{ comment: { id: string } }>(await commenting);
      const commentId = comment.comment.id;
      await expect(commentRow(member, commentId)).toContainText(commentBody);
      await owner.reload();
      await postCard(owner, postId).getByRole("button", { name: "Comments (1)", exact: true }).click();
      await commentRow(owner, commentId).getByRole("button", { name: "Reply", exact: true }).click();
      const replyBody = "We will add an example task and a review checklist to the welcome guide.";
      await commentRow(owner, commentId).getByRole("textbox", { name: "Your reply", exact: true }).fill(replyBody);
      const replying = waitMutation(owner, `/api/circle-posts/${postId}/comments`, "POST");
      await commentRow(owner, commentId).getByRole("button", { name: "Post reply", exact: true }).click();
      const reply = await responseData<{ comment: { id: string; parentId: string } }>(await replying);
      expect(reply.comment.parentId).toBe(commentId);
      await expect(commentRow(owner, reply.comment.id)).toContainText(replyBody);
      await member.reload();
      await postCard(member, postId).getByRole("button", { name: /^Comments \(/u }).click();
      await commentRow(member, commentId).getByRole("button", { name: "View replies (1)", exact: true }).click();
      await expect(commentRow(member, reply.comment.id)).toContainText(replyBody);
      const helpfulComment = waitMutation(member, `/api/circle-comments/${reply.comment.id}/reaction`, "PUT");
      await commentRow(member, reply.comment.id).getByRole("button", { name: /^Helpful(?:\s|$)/u }).first().click();
      expect(await responseData(await helpfulComment)).toMatchObject({ reaction: { active: true, count: 1 } });
      await openActions(commentRow(member, commentId), "Comment");
      await commentRow(member, commentId).getByRole("button", { name: "Edit comment", exact: true }).click();
      const commentEditor = member.getByRole("dialog", { name: "Edit comment", exact: true });
      const revisedComment = "A short example task, a named reviewer and a clear feedback checklist help contributors.";
      await commentEditor.getByRole("textbox", { name: "Comment text", exact: true }).fill(revisedComment);
      const editingComment = waitMutation(member, `/api/circle-comments/${commentId}`, "PATCH");
      await commentEditor.getByRole("button", { name: "Save changes", exact: true }).click();
      expect((await editingComment).ok()).toBe(true);
      await expect(commentEditor).toHaveCount(0);
      await expect(commentRow(member, commentId)).toContainText(revisedComment);
      await openActions(commentRow(member, commentId), "Comment");
      await commentRow(member, commentId).getByRole("button", { name: "Delete comment", exact: true }).click();
      const deletingComment = waitMutation(member, `/api/circle-comments/${commentId}`, "DELETE");
      await member.getByRole("dialog", { name: "Delete comment?", exact: true }).getByRole("button", { name: "Confirm delete comment", exact: true }).click();
      expect(await responseData(await deletingComment)).toMatchObject({ deleted: true, id: commentId });
      await expect(commentRow(member, commentId)).toHaveCount(0);
      await member.reload();
      await postCard(member, postId).getByRole("button", { name: "Comments (1)", exact: true }).click();
      await expect(commentRow(member, reply.comment.id)).toContainText(replyBody);
      await expect(commentRow(member, reply.comment.id).getByRole("button", { name: /^Helpful(?:\s|$)/u }).first()).toHaveAttribute("aria-pressed", "true");

      await openActions(postCard(owner, postId), "Post");
      await postCard(owner, postId).getByRole("button", { name: "Edit post", exact: true }).click();
      editor = owner.getByRole("dialog", { name: "Edit post", exact: true });
      await editor.getByRole("textbox", { name: "Title (optional)", exact: true }).fill("A clearer first contribution workflow");
      await editor.getByRole("textbox", { name: "Post text", exact: true }).fill("Share a specific onboarding improvement and why it made the first contribution easier.");
      const editingPost = waitMutation(owner, `/api/circle-posts/${postId}`, "PATCH");
      await editor.getByRole("button", { name: "Save changes", exact: true }).click();
      expect((await editingPost).ok()).toBe(true);
      await expect(editor).toHaveCount(0);
      for (const [action, badge] of [["Mark resolved", "Resolved"], ["Pin post", "Pinned"], ["Lock discussion", "Locked discussion"]] as const) {
        await openActions(postCard(owner, postId), "Post");
        const changing = waitMutation(owner, `/api/circle-posts/${postId}`, "PATCH");
        await postCard(owner, postId).getByRole("button", { name: action, exact: true }).click();
        expect((await changing).ok()).toBe(true);
        await expect(postCard(owner, postId)).toContainText(badge);
      }
      await member.reload();
      await expect(postCard(member, postId)).toContainText("A clearer first contribution workflow");
      await expect(postCard(member, postId)).toContainText("Resolved");
      await expect(postCard(member, postId)).toContainText("Pinned");
      await postCard(member, postId).getByRole("button", { name: /^Comments \(/u }).click();
      await expect(postCard(member, postId).getByRole("textbox", { name: "Your comment", exact: true })).toHaveCount(0);
      await expect(postCard(member, postId)).toContainText("Locked discussion");
      await expectNoHorizontalOverflow(member);
      await expectControlsWithinViewport(member.locator(".circle-detail-page"));
      await expectNonOverlappingControls(member.locator(".circle-detail-page"));
      await member.screenshot({ path: testInfo.outputPath("circle-discussion-mobile-locked-question.png") });
      await openActions(postCard(owner, postId), "Post");
      const unlocking = waitMutation(owner, `/api/circle-posts/${postId}`, "PATCH");
      await postCard(owner, postId).getByRole("button", { name: "Unlock discussion", exact: true }).click();
      expect((await unlocking).ok()).toBe(true);
      await owner.goto(appUrl(`/circles/${circleId}?post=${postId}`));
      await expect(postCard(owner, postId)).toBeVisible();
      await expect(owner.getByRole("link", { name: "All discussions", exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(owner);
      await expectControlsWithinViewport(owner.locator(".circle-detail-page"));
      await owner.screenshot({ path: testInfo.outputPath("circle-discussion-desktop-permalink.png") });
      await owner.getByRole("link", { name: "All discussions", exact: true }).click();
      await owner.getByRole("textbox", { name: "Search discussions", exact: true }).fill("clearer first contribution");
      await owner.getByRole("button", { name: "Search discussions", exact: true }).click();
      await expect(postCard(owner, postId)).toBeVisible();
      await owner.getByRole("combobox", { name: "Discussion type", exact: true }).selectOption("QUESTION");
      await expect(postCard(owner, postId)).toBeVisible();
      await openActions(postCard(owner, postId), "Post");
      await expect(postCard(owner, postId).getByRole("link", { name: "Report post", exact: true })).toHaveCount(0);
      await openActions(postCard(member, postId), "Post");
      await expect(postCard(member, postId).getByRole("link", { name: "Report post", exact: true })).toHaveAttribute("href", `/report?circlePost=${postId}`);
      await postCard(owner, postId).getByRole("button", { name: "Delete post", exact: true }).click();
      const deleting = waitMutation(owner, `/api/circle-posts/${postId}`, "DELETE");
      await owner.getByRole("dialog", { name: "Delete post?", exact: true }).getByRole("button", { name: "Confirm delete post", exact: true }).click();
      expect(await responseData(await deleting)).toMatchObject({ deleted: true, id: postId });
      await expect(postCard(owner, postId)).toHaveCount(0);
      await member.reload();
      await expect(postCard(member, postId)).toHaveCount(0);
      const inaccessible = await member.request.get(appUrl(`/api/circle-posts/${postId}`));
      expect(inaccessible.status()).toBe(404);
      expect(errors).toEqual([]);
      expect(ownerCsp).toEqual([]);
      expect(memberCsp).toEqual([]);
    } finally {
      await ownerContext.close();
      await memberContext.close();
    }
  });
});
