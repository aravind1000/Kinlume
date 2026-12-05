import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { APP_ORIGIN, apiData, appUrl, loginViaApi } from "./support/nexus";
import { expectNoHorizontalOverflow } from "./support/accessibility";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const enabled = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(testDatabaseUrl && ["/nexus_test", "/nexus_e2e"].includes(new URL(testDatabaseUrl).pathname));
const headers = { origin: APP_ORIGIN };

test.describe("resource management workflows", () => {
  test.skip(!enabled, "Requires the explicitly enabled disposable nexus_test database.");
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== "chromium", "Mutations run once against the disposable seed."); });

  test("opportunity owners edit metadata and review applicants while applications remain intact", async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    const ownerContext = await browser.newContext();
    const applicantContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    const applicant = await applicantContext.newPage();
    try {
      await loginViaApi(owner, "recruiter", testInfo);
      await loginViaApi(applicant, "engineer", testInfo);
      const title = `Resource E2E opening ${crypto.randomUUID().slice(0, 8)}`;
      const created = await apiData<{ opportunity: { id: string } }>(await owner.request.post(appUrl("/api/opportunities"), { headers, data: { type: "COLLABORATION", title, description: "Build and validate a production workflow with a small engineering team.", skills: [], remote: true, visibility: "PUBLIC" } }));
      const opportunityId = created.opportunity.id;
      await applicant.goto(appUrl(`/opportunities/${opportunityId}`));
      await expect(applicant.getByRole("heading", { name: title })).toBeVisible();
      await applicant.getByRole("textbox", { name: "Application message" }).fill("I can deliver the backend workflow and verify it with customers.");
      await applicant.getByRole("button", { name: "Send application", exact: true }).click();
      await expect(applicant.getByRole("button", { name: "Withdraw application" })).toBeVisible();

      await owner.goto(appUrl(`/opportunities/${opportunityId}`));
      await expect(owner.getByRole("heading", { name: "Applications (1)" })).toBeVisible();
      const revisedTitle = `${title} updated`;
      const revisedDescription = "Build an accessible, reliable customer workflow with clear milestones and a small engineering team.";
      await owner.getByRole("button", { name: "Edit opportunity", exact: true }).click();
      const editor = owner.getByRole("dialog", { name: "Edit opportunity", exact: true });
      await expect(editor.getByRole("textbox", { name: "Title", exact: true })).toBeFocused();
      await editor.getByRole("textbox", { name: "Title", exact: true }).fill(revisedTitle);
      await editor.getByRole("textbox", { name: "Description", exact: true }).fill(revisedDescription);
      await editor.getByLabel("Skills, separated by commas").fill("React, TypeScript");
      await editor.getByLabel("Minimum budget", { exact: true }).fill("500");
      await editor.getByLabel("Maximum budget", { exact: true }).fill("1500");
      await editor.getByLabel("Currency code", { exact: true }).fill("INR");
      await editor.getByRole("button", { name: "Save opportunity", exact: true }).click();
      await expect(editor).toBeHidden();
      await owner.reload();
      await expect(owner.getByRole("heading", { name: revisedTitle, exact: true })).toBeVisible();
      await expect(owner.getByText(revisedDescription, { exact: true })).toBeVisible();
      await expect(owner.getByRole("heading", { name: "Applications (1)" })).toBeVisible();
      const updatedListing = await apiData<{ opportunity: { title: string; budgetMin: string; budgetMax: string; currency: string; skills: { skill: { name: string } }[] } }>(await owner.request.get(appUrl(`/api/opportunities/${opportunityId}`)));
      expect(updatedListing.opportunity).toMatchObject({ title: revisedTitle, currency: "INR" });
      expect(Number(updatedListing.opportunity.budgetMin)).toBe(500);
      expect(Number(updatedListing.opportunity.budgetMax)).toBe(1500);
      expect(updatedListing.opportunity.skills.map(({ skill }) => skill.name).sort()).toEqual(["React", "TypeScript"]);
      await owner.getByRole("combobox", { name: /Status for/ }).selectOption("SHORTLISTED");
      await expect(owner.locator(".form-notice[role='status']").filter({ hasText: "Application updated" })).toBeVisible();
      await applicant.reload();
      await expect(applicant.getByText("SHORTLISTED", { exact: true })).toBeVisible();
      await applicant.getByRole("button", { name: "Withdraw application" }).click();
      await expect(applicant.getByText("WITHDRAWN", { exact: true })).toBeVisible();
      await owner.getByRole("combobox", { name: "Listing status", exact: true }).selectOption("CLOSED");
      await expect(owner.locator(".form-notice[role='status']").filter({ hasText: "Listing status updated" })).toBeVisible();
      await owner.goto(appUrl("/opportunities"));
      await owner.getByRole("button", { name: "Your listings", exact: true }).click();
      await expect(owner.getByRole("link", { name: revisedTitle })).toBeVisible();
      // Repeating a search and selecting the current type must not leave a spinner forever.
      await owner.getByRole("button", { name: "All", exact: true }).click();
      await owner.getByRole("button", { name: "Search", exact: true }).click();
      await expect(owner.getByRole("link", { name: revisedTitle })).toBeVisible();
    } finally { await ownerContext.close(); await applicantContext.close(); }
  });

  test("event owners edit details while RSVP, hosting and calendar download remain connected", async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    const ownerContext = await browser.newContext();
    const attendeeContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    const attendee = await attendeeContext.newPage();
    try {
      await loginViaApi(owner, "creator", testInfo);
      await loginViaApi(attendee, "mentor", testInfo);
      const title = `Resource E2E event ${crypto.randomUUID().slice(0, 8)}`;
      const created = await apiData<{ event: { id: string } }>(await owner.request.post(appUrl("/api/events"), { headers, data: { title, description: "A useful online discussion to validate the complete event attendance workflow.", startsAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: "Asia/Kolkata", mode: "ONLINE", meetingUrl: "https://example.com/resource-meeting", capacity: 1, tags: [] } }));
      const eventId = created.event.id;
      await attendee.goto(appUrl(`/events/${eventId}`));
      await expect(attendee.getByRole("heading", { name: title })).toBeVisible();
      await expect(attendee.getByRole("link", { name: "Join online meeting" })).toHaveCount(0);
      await attendee.getByRole("button", { name: "RSVP", exact: true }).click();
      await expect(attendee.getByRole("link", { name: "Join online meeting" })).toHaveAttribute("href", "https://example.com/resource-meeting");
      await expect(attendee.getByRole("link", { name: "Event conversation" })).toBeVisible();
      const revisedTitle = `${title} updated`;
      await owner.goto(appUrl(`/events/${eventId}`));
      await owner.getByRole("button", { name: "Edit event", exact: true }).click();
      const editor = owner.getByRole("dialog", { name: "Edit event", exact: true });
      await editor.getByRole("textbox", { name: "Event title", exact: true }).fill(revisedTitle);
      await editor.getByLabel("Capacity (blank for unlimited)", { exact: true }).fill("2");
      await editor.getByLabel("Meeting URL").fill("https://example.com/updated-private-meeting");
      await editor.getByLabel("Tags, separated by commas", { exact: true }).fill("Product, Roundtable");
      await editor.getByRole("button", { name: "Save event", exact: true }).click();
      await expect(editor).toBeHidden();
      await owner.reload();
      await expect(owner.getByRole("heading", { name: revisedTitle, exact: true })).toBeVisible();
      await expect(owner.getByText("1 confirmed attendee", { exact: true })).toBeVisible();
      await expect(owner.getByText("2 total places", { exact: true })).toBeVisible();
      await owner.goto(appUrl("/events"));
      await owner.getByRole("button", { name: "Hosting", exact: true }).click();
      const hostedCard = owner.locator("article.event-card").filter({ has: owner.getByRole("link", { name: revisedTitle, exact: true }) });
      await expect(hostedCard.getByRole("link", { name: "Manage event", exact: true })).toBeVisible();
      await expect(hostedCard.getByRole("button", { name: "RSVP", exact: true })).toHaveCount(0);

      await attendee.reload();
      await expect(attendee.getByRole("heading", { name: revisedTitle, exact: true })).toBeVisible();
      await expect(attendee.getByRole("link", { name: "Join online meeting" })).toHaveAttribute("href", "https://example.com/updated-private-meeting");
      const downloadPromise = attendee.waitForEvent("download");
      await attendee.getByRole("button", { name: "Add to calendar", exact: true }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^resource-e2e-event-.*-updated\.ics$/);
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();
      if (!downloadPath) throw new Error("Calendar download did not produce a local file.");
      const calendar = (await readFile(downloadPath, "utf8")).replace(/\r\n /g, "");
      expect(calendar).toContain(`SUMMARY:${revisedTitle}\r\n`);
      expect(calendar).toContain(`URL:${appUrl(`/events/${eventId}`)}\r\n`);
      expect(calendar).toMatch(/DTSTART:\d{8}T\d{6}Z/);
      expect(calendar).not.toContain("updated-private-meeting");
      await expectNoHorizontalOverflow(attendee);
      await attendee.getByRole("button", { name: "Cancel RSVP", exact: true }).click();
      await expect(attendee.getByRole("button", { name: "RSVP", exact: true })).toBeVisible();
      await expect(attendee.getByRole("link", { name: "Join online meeting" })).toHaveCount(0);
      await owner.goto(appUrl(`/events/${eventId}`));
      await owner.getByRole("button", { name: "Cancel event", exact: true }).click();
      await owner.getByRole("button", { name: "Confirm cancellation", exact: true }).click();
      await expect(owner.getByText("Cancelled", { exact: true })).toBeVisible();
    } finally { await ownerContext.close(); await attendeeContext.close(); }
  });

  test("saved people persist across reload and can be removed from the collection", async ({ page }, testInfo) => {
    await loginViaApi(page, "recruiter", testInfo);
    const payload = await apiData<{ matches: { id: string; status: string; candidate: { name: string } }[] }>(await page.request.get(appUrl("/api/matches?limit=20")));
    const match = payload.matches.find((item) => item.status !== "SAVED");
    expect(match, "The disposable recruiter fixture should have an unsaved recommendation").toBeDefined();
    if (!match) throw new Error("No unsaved recommendation is available in the disposable fixture.");
    await page.goto(appUrl("/matches"));
    const matchCard = page.locator("article.person-card").filter({ has: page.locator(`a[href="/matches/${match.id}"]`) });
    await matchCard.getByRole("button", { name: `Save ${match.candidate.name}`, exact: true }).click();
    await expect(matchCard.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Saved people", exact: true }).click();
    await expect(page).toHaveURL(/\/matches\?view=saved$/);
    await expect(matchCard).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Saved people", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(matchCard).toBeVisible();
    await matchCard.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true }).click();
    await expect(matchCard).toHaveCount(0);
    await page.reload();
    await expect(matchCard).toHaveCount(0);
  });

  test("Circle details load directly and members publish comments", async ({ page }, testInfo) => {
    await loginViaApi(page, "engineer", testInfo);
    const created = await apiData<{ circle: { id: string } }>(await page.request.post(appUrl("/api/circles"), { headers, data: { name: `Resource E2E Circle ${crypto.randomUUID().slice(0, 8)}`, description: "A focused Circle to verify that members can discuss useful work together.", category: "Engineering", rules: "Respect privacy and contribute practical context.", visibility: "PUBLIC", tags: [] } }));
    const circleId = created.circle.id;
    await page.goto(appUrl(`/circles/${circleId}`));
    await page.getByRole("button", { name: "Start discussion", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Start a discussion" });
    await dialog.getByLabel("Discussion", { exact: true }).fill("Which customer workflow should we validate first?");
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole("button", { name: "Comments (0)", exact: true }).click();
    await page.getByLabel("Your comment", { exact: true }).fill("Start with the workflow customers repeat every day.");
    await page.getByRole("button", { name: "Post comment", exact: true }).click();
    await expect(page.getByText("Start with the workflow customers repeat every day.", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "About", exact: true }).click();
    await expect(page.getByText("Respect privacy and contribute practical context.", { exact: true })).toBeVisible();
  });

  test("private Circle owners invite members and the inbox preserves consent before revealing posts", async ({ browser }, testInfo) => {
    const ownerContext = await browser.newContext();
    const inviteeContext = await browser.newContext();
    const owner = await ownerContext.newPage();
    const invitee = await inviteeContext.newPage();
    try {
      await loginViaApi(owner, "designer", testInfo);
      const invitedUser = await loginViaApi(invitee, "engineer", testInfo);
      const name = `Private E2E Circle ${crypto.randomUUID().slice(0, 8)}`;
      const rules = "Private Circle members must keep discussion details within the group.";
      const secretPost = "The private launch discussion must remain hidden until invitation acceptance.";
      const created = await apiData<{ circle: { id: string } }>(await owner.request.post(appUrl("/api/circles"), { headers, data: { name, description: "A private founder Circle with invitation-only participation and consent.", category: "Startups", rules, visibility: "INVITE_ONLY", tags: [] } }));
      const circleId = created.circle.id;
      await apiData(await owner.request.post(appUrl(`/api/circles/${circleId}/posts`), { headers, data: { type: "DISCUSSION", body: secretPost } }));
      await owner.goto(appUrl(`/circles/${circleId}`));
      await owner.getByRole("tab", { name: "Manage", exact: true }).click();
      await owner.getByLabel("Member email or user ID", { exact: true }).fill("engineer@nexus.local");
      await owner.getByRole("button", { name: "Invite member", exact: true }).click();
      await expect(owner.locator(".form-notice[role='status']").filter({ hasText: "Invitation recorded" })).toBeVisible();
      await expect(owner.getByText("Invitation pending", { exact: true })).toBeVisible();
      await invitee.goto(appUrl("/circles"));
      await expect(invitee.getByRole("heading", { name: "Invitations and requests", exact: true })).toBeVisible();
      await invitee.getByRole("link", { name, exact: true }).click();
      await expect(invitee.getByRole("button", { name: "Accept invitation", exact: true })).toBeVisible();
      await expect(invitee.getByText(rules, { exact: true })).toBeVisible();
      await expect(invitee.getByText(secretPost, { exact: true })).toHaveCount(0);
      await expect(invitee.getByRole("button", { name: "Start discussion", exact: true })).toHaveCount(0);
      await invitee.getByRole("button", { name: "Accept invitation", exact: true }).click();
      await expect(invitee.getByRole("button", { name: "Start discussion", exact: true })).toBeVisible();
      await expect(invitee.getByText(secretPost, { exact: true })).toBeVisible();
      const members = await apiData<{ members: { userId: string; status: string; invitedAt: string | null }[] }>(await owner.request.get(appUrl(`/api/circles/${circleId}/members`)));
      expect(members.members.find((member) => member.userId === invitedUser.id)).toMatchObject({ status: "ACTIVE", invitedAt: null });
    } finally { await ownerContext.close(); await inviteeContext.close(); }
  });
});
