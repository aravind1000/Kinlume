import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Response } from "@playwright/test";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { apiData, appUrl, loginViaApi } from "./support/nexus";

const widths = [1440, 768, 390, 320];
type EventRow = { id: string; title: string; startsAt: string; mode: string; meetingUrl?: string | null; viewerStatus?: string | null; cancelledAt?: string | null; conversation?: { id: string } | null };
type EventPage = { events: EventRow[]; nextCursor?: string | null };

async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Event request returned HTTP ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}
function mutation(page: Page, path: string, method: string) {
  return page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
}
function listing(page: Page, matches: (query: URLSearchParams) => boolean) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/events" && response.request().method() === "GET" && matches(url.searchParams);
  });
}
function eventCard(page: Page, id: string) {
  return page.locator("article.event-card").filter({ has: page.locator(`a[href="/events/${id}"]`) });
}
async function theme(page: Page, value: "light" | "dark") {
  await selectApplicationTheme(page, value);
  await expect(page.locator("html")).toHaveAttribute("data-theme", value);
}
async function settled(page: Page, selector: string) {
  await expect.poll(() => page.locator(selector).evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
}
async function geometry(page: Page, selector: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await settled(page, selector);
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(page.locator(selector));
  await expectNonOverlappingControls(page.locator(selector));
  await expectAccessibleSmoke(page);
}

test.describe("compact connected Events experience", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Events journeys require an opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Events tests require exactly the guarded nexus_test database.");
  });

  test("directory filters and real cursor pages remain compact across desktop, tablet and mobile", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const marker = `Fieldwork ${crypto.randomUUID().slice(0, 8)}`;
    const ownedIds: string[] = [];
    try {
      const owner = await loginViaApi(page, "founder", testInfo);
      const now = Date.now();
      const records = Array.from({ length: 13 }, (_, index) => ({
        id: `events-layout-${crypto.randomUUID()}`, slug: `events-layout-${crypto.randomUUID()}`, organizerId: owner.id,
        title: `${marker} session ${String(index + 1).padStart(2, "0")}`,
        description: "A focused session to share useful product questions and practical engineering lessons.",
        startsAt: new Date(now + (index === 12 ? 40 * 24 : index + 1) * 3_600_000), timezone: "UTC",
        mode: (["ONLINE", "OFFLINE", "HYBRID"] as const)[index % 3]!,
        location: index % 3 === 0 ? null : "Bengaluru studio", meetingUrl: index % 3 === 1 ? null : "https://example.com/private-test-room",
        capacity: 8, tags: ["Product", "Engineering"],
      }));
      const history = { ...records[0]!, id: `events-layout-${crypto.randomUUID()}`, slug: `events-layout-${crypto.randomUUID()}`, title: `${marker} previous gathering`, startsAt: new Date(now - 48 * 3_600_000) };
      ownedIds.push(...records.map(({ id }) => id), history.id);
      // A bounded, exact-ID fixture avoids changing the application's 10/day
      // event-creation abuse limit just to exercise a 12-item cursor page.
      await prisma.event.createMany({ data: [...records, history] });
      await page.goto(appUrl("/events"));
      await expect(page.getByRole("heading", { name: "Events", level: 1, exact: true })).toBeVisible();
      await page.getByRole("textbox", { name: "Search events", exact: true }).fill(marker);
      const firstRequest = listing(page, (query) => query.get("q") === marker && !query.has("cursor"));
      await page.getByRole("textbox", { name: "Search events", exact: true }).press("Enter");
      const first = await responseData<EventPage>(await firstRequest);
      expect(first.events).toHaveLength(12);
      expect(first.nextCursor).toBeTruthy();
      await expect(page.locator("article.event-card")).toHaveCount(12);
      const secondRequest = listing(page, (query) => query.get("q") === marker && query.get("cursor") === first.nextCursor);
      await page.getByRole("button", { name: "Load more events", exact: true }).click();
      const second = await responseData<EventPage>(await secondRequest);
      expect(second.events).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      await expect(page.locator("article.event-card")).toHaveCount(13);
      expect(new Set([...first.events, ...second.events].map(({ id }) => id)).size).toBe(13);
      for (const record of records) await expect(eventCard(page, record.id)).toBeVisible();
      await expect(page.getByRole("button", { name: "Load more events", exact: true })).toHaveCount(0);

      for (const appearance of ["light", "dark"] as const) {
        await theme(page, appearance);
        for (const width of widths) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(page, ".events-page");
          const heights = await page.locator("article.event-card").evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().height));
          for (const height of heights) expect(height, "Event cards should remain compact instead of becoming oversized panels").toBeLessThanOrEqual(width < 640 ? 300 : 260);
          await expectTextContrast(page.getByRole("heading", { name: "Events", level: 1, exact: true }));
          await page.screenshot({ path: testInfo.outputPath(`events-directory-${appearance}-${width}.png`) });
        }
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      await settled(page, ".events-page");
      expect(await page.locator("article.event-card").first().evaluate((element) => {
        const style = getComputedStyle(element);
        return style.animationName === "none" && style.transitionDuration.split(",").every((duration) => Number.parseFloat(duration) <= 0.0001);
      })).toBe(true);

      const onlineRequest = listing(page, (query) => query.get("q") === marker && query.get("mode") === "ONLINE" && !query.has("cursor"));
      await page.getByRole("combobox", { name: "Event format", exact: true }).selectOption("ONLINE");
      const online = await responseData<EventPage>(await onlineRequest);
      expect(online.events.map(({ id }) => id).sort()).toEqual(records.filter(({ mode }) => mode === "ONLINE").map(({ id }) => id).sort());
      await expect(page.locator("article.event-card")).toHaveCount(online.events.length);
      for (const period of ["this-week", "this-month"] as const) {
        const datedRequest = listing(page, (query) => query.get("mode") === "ONLINE" && query.has("from") && query.has("to"));
        await page.getByRole("combobox", { name: "Event date", exact: true }).selectOption(period);
        const response = await datedRequest;
        const bounds = new URL(response.url()).searchParams;
        const from = new Date(bounds.get("from")!).getTime(); const to = new Date(bounds.get("to")!).getTime();
        expect(Number.isFinite(from) && Number.isFinite(to) && to > from).toBe(true);
        const dated = await responseData<EventPage>(response);
        expect(dated.events.map(({ id }) => id).sort()).toEqual(records.filter((record) => record.mode === "ONLINE" && record.startsAt.getTime() >= from && record.startsAt.getTime() < to).map(({ id }) => id).sort());
        await expect(page.locator("article.event-card")).toHaveCount(dated.events.length);
      }
      const clearedRequest = listing(page, (query) => !query.has("q") && !query.has("mode") && !query.has("from") && !query.has("to"));
      await page.getByRole("button", { name: "Clear filters", exact: true }).first().click();
      await responseData<EventPage>(await clearedRequest);
      await expect(page.getByRole("textbox", { name: "Search events", exact: true })).toHaveValue("");
      await expect(page.getByRole("combobox", { name: "Event format", exact: true })).toHaveValue("all");
      await expect(page.getByRole("combobox", { name: "Event date", exact: true })).toHaveValue("all");
      await page.getByRole("textbox", { name: "Search events", exact: true }).fill(marker);
      const searchRequest = listing(page, (query) => query.get("q") === marker);
      await page.getByRole("textbox", { name: "Search events", exact: true }).press("Enter");
      await responseData(await searchRequest);
      const historyRequest = listing(page, (query) => query.get("view") === "past" && query.get("q") === marker);
      await page.getByRole("button", { name: "Past events", exact: true }).click();
      expect((await responseData<EventPage>(await historyRequest)).events.map(({ id }) => id)).toEqual([history.id]);
      await expect(page.getByRole("combobox", { name: "Event date", exact: true })).toHaveCount(0);
      await expect(eventCard(page, history.id).getByRole("button", { name: "RSVP", exact: true })).toHaveCount(0);
      await geometry(page, ".events-page");
      expect(errors).toEqual([]);
      expect(violations).toEqual([]);
    } finally {
      if (ownedIds.length) await prisma.event.deleteMany({ where: { id: { in: ownedIds } } });
      await prisma.$disconnect();
    }
  });

  test("mobile creation, editing, waitlisting, promotion, calendar and cancellation stay connected", async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "UTC", reducedMotion: "reduce" });
    const attendeeContext = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "UTC", reducedMotion: "reduce" });
    const waitingContext = await browser.newContext({ viewport: { width: 320, height: 800 }, timezoneId: "UTC", reducedMotion: "reduce" });
    const owner = await ownerContext.newPage(); const attendee = await attendeeContext.newPage(); const waiting = await waitingContext.newPage();
    const errors: string[] = [];
    for (const page of [owner, attendee, waiting]) page.on("pageerror", (error) => errors.push(error.message));
    const violations = await Promise.all([owner, attendee, waiting].map((page) => installCspRecorder(page)));
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    let eventId: string | undefined;
    try {
      const organizer = await loginViaApi(owner, "creator", testInfo);
      const firstMember = await loginViaApi(attendee, "mentor", testInfo);
      const secondMember = await loginViaApi(waiting, "engineer", testInfo);
      const title = `Useful product roundtable ${crypto.randomUUID().slice(0, 8)}`;
      const meeting = `https://example.com/private-room/${crypto.randomUUID()}`;
      await owner.goto(appUrl("/events"));
      await owner.getByRole("button", { name: "Create event", exact: true }).click();
      const create = owner.getByRole("dialog", { name: "Create an event", exact: true });
      await expect(create.getByRole("textbox", { name: "Event title", exact: true })).toBeFocused();
      await create.getByRole("textbox", { name: "Event title", exact: true }).fill(title);
      await create.getByRole("textbox", { name: "Description", exact: true }).fill("A small, practical discussion for product builders to share a clear question and leave with one useful next step.");
      await create.getByLabel("Starts (your local time)", { exact: true }).fill(new Date(Date.now() + 48 * 3_600_000).toISOString().slice(0, 16));
      await create.getByLabel("Capacity (blank for unlimited)", { exact: true }).fill("1");
      await create.getByLabel("Meeting URL", { exact: true }).fill(meeting);
      await expectControlsWithinViewport(create);
      await expectNonOverlappingControls(create);
      await create.screenshot({ path: testInfo.outputPath("events-mobile-create.png") });
      const creation = mutation(owner, "/api/events", "POST");
      await create.getByRole("button", { name: "Create event", exact: true }).click();
      const created = await responseData<{ event: EventRow }>(await creation);
      eventId = created.event.id;
      await expect(create).toBeHidden();
      await owner.goto(appUrl(`/events/${eventId}`));
      await expect(owner.getByRole("heading", { name: title, level: 1, exact: true })).toBeVisible();
      for (const page of [attendee, waiting]) {
        await page.goto(appUrl(`/events/${eventId}`));
        await expect(page.getByRole("heading", { name: title, level: 1, exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "Join online meeting", exact: true })).toHaveCount(0);
        const beforeRsvp = await apiData<{ event: EventRow }>(await page.request.get(appUrl(`/api/events/${eventId}`)));
        expect(beforeRsvp.event.meetingUrl).toBeNull();
      }
      const firstRsvp = mutation(attendee, `/api/events/${eventId}/rsvp`, "POST");
      await attendee.getByRole("button", { name: "RSVP", exact: true }).click();
      expect(await responseData(await firstRsvp)).toMatchObject({ attendee: { eventId, status: "RSVP" } });
      await expect(attendee.getByRole("link", { name: "Join online meeting", exact: true })).toHaveAttribute("href", meeting);
      await expect(attendee.getByRole("link", { name: "Event conversation", exact: true })).toBeVisible();
      const waitingRsvp = mutation(waiting, `/api/events/${eventId}/rsvp`, "POST");
      await waiting.getByRole("button", { name: "RSVP", exact: true }).click();
      expect(await responseData(await waitingRsvp)).toMatchObject({ attendee: { eventId, status: "WAITLISTED" } });
      await expect(waiting.getByRole("button", { name: "Leave waiting list", exact: true })).toBeVisible();
      await expect(waiting.getByRole("link", { name: "Join online meeting", exact: true })).toHaveCount(0);
      await expect(waiting.getByRole("link", { name: "Event conversation", exact: true })).toHaveCount(0);
      await geometry(waiting, ".event-detail-page");
      await waiting.screenshot({ path: testInfo.outputPath("events-mobile-waitlist.png") });
      const cancelRsvp = mutation(attendee, `/api/events/${eventId}/rsvp`, "POST");
      await attendee.getByRole("button", { name: "Cancel RSVP", exact: true }).click();
      expect(await responseData(await cancelRsvp)).toMatchObject({ attendee: { eventId, status: "CANCELLED" } });
      await expect(attendee.getByRole("link", { name: "Join online meeting", exact: true })).toHaveCount(0);
      await waiting.reload();
      await expect(waiting.getByRole("button", { name: "Cancel RSVP", exact: true })).toBeVisible();
      await expect(waiting.getByRole("link", { name: "Join online meeting", exact: true })).toHaveAttribute("href", meeting);
      expect(await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId, userId: secondMember.id } } })).toMatchObject({ status: "RSVP" });
      expect(await prisma.eventAttendee.findUnique({ where: { eventId_userId: { eventId, userId: firstMember.id } } })).toMatchObject({ status: "CANCELLED" });

      await owner.reload();
      await owner.getByRole("button", { name: "Edit event", exact: true }).click();
      const editor = owner.getByRole("dialog", { name: "Edit event", exact: true });
      const revisedTitle = `${title} updated`;
      const revisedMeeting = `${meeting}-updated`;
      await editor.getByRole("textbox", { name: "Event title", exact: true }).fill(revisedTitle);
      await editor.getByLabel("Meeting URL", { exact: true }).fill(revisedMeeting);
      await editor.getByLabel("Tags, separated by commas", { exact: true }).fill("Product, Peer learning");
      const saving = mutation(owner, `/api/events/${eventId}`, "PATCH");
      await editor.getByRole("button", { name: "Save event", exact: true }).click();
      expect(await responseData(await saving)).toMatchObject({ event: { id: eventId, title: revisedTitle } });
      await expect(editor).toBeHidden();
      await owner.reload();
      await expect(owner.getByRole("heading", { name: revisedTitle, level: 1, exact: true })).toBeVisible();
      for (const appearance of ["light", "dark"] as const) {
        await theme(owner, appearance);
        for (const width of widths) {
          await owner.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(owner, ".event-detail-page");
          await expectTextContrast(owner.getByRole("heading", { name: revisedTitle, level: 1, exact: true }));
          const hero = owner.locator(".event-detail-card");
          expect((await hero.boundingBox())?.height).toBeLessThanOrEqual(width < 640 ? 360 : 280);
          await expect(hero).toHaveCSS("animation-name", "none");
          const titleSize = await owner.getByRole("heading", { name: revisedTitle, level: 1, exact: true }).evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
          expect(titleSize).toBeLessThanOrEqual(28);
          await owner.screenshot({ path: testInfo.outputPath(`events-detail-${appearance}-${width}.png`) });
        }
      }
      await waiting.reload();
      await expect(waiting.getByRole("link", { name: "Join online meeting", exact: true })).toHaveAttribute("href", revisedMeeting);
      const downloadPromise = waiting.waitForEvent("download");
      await waiting.getByRole("button", { name: "Add to calendar", exact: true }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/\.ics$/);
      const file = await download.path();
      if (!file) throw new Error("Calendar download was not produced");
      const calendar = (await readFile(file, "utf8")).replace(/\r\n /g, "");
      expect(calendar).toContain(`SUMMARY:${revisedTitle}\r\n`);
      expect(calendar).toContain(`URL:${appUrl(`/events/${eventId}`)}\r\n`);
      expect(calendar).not.toContain(meeting);
      expect(calendar).not.toContain(revisedMeeting);
      await waiting.goto(appUrl("/events"));
      const attending = listing(waiting, (query) => query.get("view") === "attending");
      await waiting.getByRole("button", { name: "Attending", exact: true }).click();
      await responseData(await attending);
      await expect(eventCard(waiting, eventId)).toBeVisible();
      await owner.goto(appUrl("/events"));
      const hosting = listing(owner, (query) => query.get("view") === "hosting");
      await owner.getByRole("button", { name: "Hosting", exact: true }).click();
      await responseData(await hosting);
      await expect(eventCard(owner, eventId).getByRole("link", { name: "Manage event", exact: true })).toBeVisible();
      await eventCard(owner, eventId).getByRole("link", { name: "Manage event", exact: true }).click();
      await owner.getByRole("button", { name: "Cancel event", exact: true }).click();
      await owner.getByRole("button", { name: "Keep event", exact: true }).click();
      expect((await apiData<{ event: EventRow }>(await owner.request.get(appUrl(`/api/events/${eventId}`)))).event.cancelledAt).toBeNull();
      await owner.getByRole("button", { name: "Cancel event", exact: true }).click();
      const cancelling = mutation(owner, `/api/events/${eventId}`, "DELETE");
      await owner.getByRole("button", { name: "Confirm cancellation", exact: true }).click();
      expect(await responseData(await cancelling)).toMatchObject({ event: { id: eventId, cancelledAt: expect.any(String) } });
      await expect(owner.getByText("Cancelled", { exact: true })).toBeVisible();
      await waiting.goto(appUrl(`/events/${eventId}`));
      await expect(waiting.getByText("Cancelled", { exact: true })).toBeVisible();
      await expect(waiting.getByRole("link", { name: "Join online meeting", exact: true })).toHaveCount(0);
      await expect(waiting.getByRole("link", { name: "Event conversation", exact: true })).toHaveCount(0);
      expect(await prisma.event.findUnique({ where: { id: eventId } })).toMatchObject({ organizerId: organizer.id, title: revisedTitle, cancelledAt: expect.any(Date) });
      expect(errors).toEqual([]);
      for (const recorded of violations) expect(recorded).toEqual([]);
    } finally {
      await ownerContext.close(); await attendeeContext.close(); await waitingContext.close();
      if (eventId) {
        await prisma.conversation.deleteMany({ where: { eventId } });
        await prisma.event.deleteMany({ where: { id: eventId } });
      }
      await prisma.$disconnect();
    }
  });
});
