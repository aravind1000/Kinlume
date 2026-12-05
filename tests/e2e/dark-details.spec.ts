import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectTextContrast } from "./support/accessibility";
import { contrastRatio, parseComputedColor } from "./support/color-contrast";
import { apiData, appUrl, loginViaApi } from "./support/nexus";

async function fieldBoundary(field: Locator) {
  await expect(field).toBeVisible();
  const colors = await field.evaluate((element) => {
    let node: Element | null = element;
    while (node && Number.parseFloat(getComputedStyle(node).borderTopWidth) === 0) node = node.parentElement;
    if (!node) throw new Error("The field must have a visible boundary.");
    const style = getComputedStyle(node);
    return { border: style.borderTopColor, fill: style.backgroundColor };
  });
  expect(contrastRatio(parseComputedColor(colors.border), parseComputedColor(colors.fill))).toBeGreaterThanOrEqual(3);
}

async function checkDialog(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("background-color", "rgb(36, 40, 45)");
  await expectTextContrast(dialog.getByRole("heading"));
  await expectControlsWithinViewport(dialog);
  for (const field of await dialog.locator("input:not([type=checkbox]), select, textarea").all()) await fieldBoundary(field);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test.describe("dark detail pages and dialogs", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite includes desktop and narrow mobile viewports.");
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  });

  for (const width of [1440, 320]) {
    test(`creation dialogs and directory fields are clearly separated at ${width}px`, async ({ page }, testInfo) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: 900 });
      await loginViaApi(page, width === 1440 ? "founder" : "designer", testInfo);
      for (const [route, field, trigger, dialog] of [
        ["/circles", "Search Circles", "Create Circle", "Create a Circle"],
        ["/events", "Search events", "Create event", "Create an event"],
        ["/journeys", "Search journeys", "Start a journey", "Start a Journey"],
      ]) {
        await page.goto(appUrl(route!));
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await expect(page.locator(".loading-state")).toHaveCount(0);
        await fieldBoundary(page.getByRole("textbox", { name: field!, exact: true }));
        await expectNoHorizontalOverflow(page);
        await page.getByRole("button", { name: trigger!, exact: true }).click();
        await page.screenshot({ path: testInfo.outputPath(`${route!.slice(1)}-dialog-dark-${width}.png`), animations: "disabled" });
        await checkDialog(page, dialog!);
        await expect(page.getByRole("button", { name: trigger!, exact: true })).toBeFocused();
      }
    });

    test(`real Circle, Event and Journey details retain readable fields at ${width}px`, async ({ page }, testInfo) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: 900 });
      await loginViaApi(page, "mentor", testInfo);
      const { circles } = await apiData<{ circles: { id: string }[] }>(await page.request.get(appUrl("/api/circles?view=joined&limit=10")));
      expect(circles.length).toBeGreaterThan(0);
      await page.goto(appUrl(`/circles/${circles[0]!.id}`));
      await fieldBoundary(page.getByRole("textbox", { name: "Search discussions", exact: true }));
      await fieldBoundary(page.getByRole("combobox", { name: "Discussion type", exact: true }));
      await expectTextContrast(page.getByRole("heading", { level: 1 }));
      await page.getByRole("tab", { name: "Members", exact: true }).click();
      await fieldBoundary(page.getByRole("textbox", { name: "Search displayed members", exact: true }));
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`circle-members-dark-${width}.png`), animations: "disabled" });

      const { events } = await apiData<{ events: { id: string }[] }>(await page.request.get(appUrl("/api/events?limit=10")));
      expect(events.length).toBeGreaterThan(0);
      await page.goto(appUrl(`/events/${events[0]!.id}`));
      await expectTextContrast(page.getByRole("heading", { level: 1 }));
      await fieldBoundary(page.getByRole("searchbox", { name: "Search attendees", exact: true }));
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`event-detail-dark-${width}.png`), animations: "disabled" });

      const { journeys } = await apiData<{ journeys: { id: string }[] }>(await page.request.get(appUrl("/api/journeys?view=mine&limit=12")));
      expect(journeys.length).toBeGreaterThan(0);
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new DOMException("Clipboard unavailable", "NotAllowedError"); } } });
      });
      await page.goto(appUrl(`/journeys/${journeys[0]!.id}`));
      await expectTextContrast(page.getByRole("heading", { level: 1 }));
      await page.getByRole("button", { name: "Share Journey", exact: true }).click();
      await fieldBoundary(page.getByRole("textbox", { name: "Journey link", exact: true }));
      await page.getByRole("button", { name: "Edit Journey", exact: true }).click();
      await checkDialog(page, "Edit Journey");
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`journey-detail-dark-${width}.png`), animations: "disabled" });
    });
  }
});
