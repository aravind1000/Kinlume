import { expect, test, type Locator, type Page } from "@playwright/test";
import { KINLUME_SYMBOL_PATHS } from "../../src/components/nexus/brand-symbol";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";

const retiredBrand = /\b(?:nexion|nexus)\b/iu;
const publicRoutes = ["/", "/login", "/signup", "/privacy", "/terms"] as const;
const viewports = [320, 390, 1440] as const;
const themes = ["light", "dark"] as const;

async function expectCurrentVisibleBrand(page: Page): Promise<void> {
  await expect(page).toHaveTitle(/Kinlume/u);
  expect(await page.title()).not.toMatch(retiredBrand);
  // innerText checks rendered copy, not scripts containing compatibility IDs.
  expect(await page.locator("body").innerText()).not.toMatch(retiredBrand);
  const visibleLabels = await page.locator("[aria-label], [title], img[alt]").evaluateAll((elements) =>
    elements.flatMap((element) => {
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (!bounds.width || !bounds.height || style.display === "none" || style.visibility !== "visible") return [];
      return [element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("alt")].filter((value): value is string => value !== null);
    }),
  );
  expect(visibleLabels.join("\n")).not.toMatch(retiredBrand);
}

async function expectBrandMark(logo: Locator): Promise<void> {
  await expect(logo).toBeVisible();
  await expect(logo).toBeInViewport({ ratio: 1 });
  await expect(logo).toHaveAccessibleName("Kinlume home");
  const symbol = logo.locator("svg");
  await expect(symbol).toBeVisible();
  await expect(symbol).toHaveAttribute("viewBox", "0 0 32 32");
  await expect(symbol.locator("path")).toHaveCount(Object.values(KINLUME_SYMBOL_PATHS).length);
  expect(await symbol.locator("path").evaluateAll((paths) => paths.map((path) => path.getAttribute("d"))))
    .toEqual(Object.values(KINLUME_SYMBOL_PATHS));
  const bounds = await symbol.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(24);
  expect(bounds?.height).toBeGreaterThanOrEqual(24);
}

test.describe("Kinlume identity across public and product surfaces", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers mobile and desktop sizes in both themes.");
  });

  for (const width of viewports) {
    for (const theme of themes) {
      test(`public pages show the new brand at ${width}px in ${theme} mode`, async ({ page }, testInfo) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        const violations = await installCspRecorder(page);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));

        for (const route of publicRoutes) {
          const response = await page.goto(appUrl(route));
          expect(response?.status(), `${route} must render`).toBe(200);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expectCurrentVisibleBrand(page);
          await expectBrandMark(page.getByRole("link", { name: "Kinlume home", exact: true }).first());
          await expectAccessibleSmoke(page);
          await expectNoHorizontalOverflow(page);
          const header = page.locator("header").first();
          await expectControlsWithinViewport(header);
          await expectNonOverlappingControls(header);
          if (route === "/" && width !== 320) {
            await page.screenshot({ path: testInfo.outputPath(`kinlume-landing-${width}-${theme}.png`), animations: "disabled" });
          }
        }
        expect(errors).toEqual([]);
        expect(violations).toEqual([]);
      });

      test(`signed-in header retains the logo at ${width}px in ${theme} mode`, async ({ page }, testInfo) => {
        test.setTimeout(60_000);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
        const violations = await installCspRecorder(page);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await loginViaApi(page, "designer", testInfo);
        await page.goto(appUrl("/home"));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const header = page.getByRole("banner");
        const logo = header.getByRole("link", { name: "Kinlume home", exact: true });
        await expectBrandMark(logo);
        await expect(logo).toHaveAttribute("href", "/home");
        await expect(header.getByRole("button", { name: "Open search", exact: true })).toBeVisible();
        await expect(header.getByRole("button", { name: "More navigation", exact: true })).toBeVisible();
        await expect(header.getByRole("link", { name: "View your profile", exact: true })).toBeVisible();
        if (width < 600) {
          const bounds = await logo.boundingBox();
          expect(bounds?.width).toBeGreaterThanOrEqual(44);
          expect(bounds?.height).toBeGreaterThanOrEqual(44);
          await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link")).toHaveCount(5);
        } else {
          await expect(logo.getByText("Kinlume", { exact: true })).toBeVisible();
        }
        await expectCurrentVisibleBrand(page);
        await expectControlsWithinViewport(header);
        await expectNonOverlappingControls(header);
        await expectNoHorizontalOverflow(page);
        if (width !== 320) {
          await page.screenshot({ path: testInfo.outputPath(`kinlume-home-${width}-${theme}.png`), animations: "disabled" });
        }

        await header.getByRole("button", { name: "More navigation", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
        await expect(menu.getByRole("link", { name: "Kinlume Agent", exact: true })).toHaveAttribute("href", "/agent");
        await expectCurrentVisibleBrand(page);
        await page.keyboard.press("Escape");
        await header.getByRole("button", { name: "Open search", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Search Kinlume", exact: true })).toBeVisible();
        await expect(page.getByRole("combobox", { name: "Search Kinlume", exact: true })).toBeFocused();
        await expectCurrentVisibleBrand(page);
        expect(errors).toEqual([]);
        expect(violations).toEqual([]);
      });
    }
  }

  test("metadata, installable icons, and social previews serve the same identity", async ({ page, request }) => {
    await page.goto(appUrl("/"));
    await expect(page.locator('meta[name="application-name"]')).toHaveAttribute("content", "Kinlume");
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "Kinlume");
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute("content", "Kinlume");
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Kinlume/u);
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /\/kinlume-social\.png\?v=kinlume-2$/u);
    await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute("content", "1200");
    await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute("content", "630");
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute("content", /\/kinlume-social\.png\?v=kinlume-2$/u);
    await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute("href", "/icon.svg?v=kinlume-2");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/apple-touch-icon.png?v=kinlume-2");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest?v=kinlume-2");

    const manifestResponse = await request.get(appUrl("/manifest.webmanifest?v=kinlume-2"));
    expect(manifestResponse).toBeOK();
    const manifest = await manifestResponse.json() as {
      name: string; short_name: string; start_url: string;
      icons: { src: string; sizes: string; type: string; purpose: string }[];
    };
    expect(manifest.name).toContain("Kinlume");
    expect(manifest.short_name).toBe("Kinlume");
    expect(manifest.start_url).toBe("/home");
    expect(JSON.stringify(manifest)).not.toMatch(retiredBrand);
    expect(manifest.icons).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: "/icon-192.png?v=kinlume-2", sizes: "192x192", purpose: "any" }),
      expect.objectContaining({ src: "/icon-512.png?v=kinlume-2", sizes: "512x512", purpose: "any" }),
      expect.objectContaining({ src: "/icon-maskable-512.png?v=kinlume-2", sizes: "512x512", purpose: "maskable" }),
    ]));

    for (const path of ["/icon.svg", "/icon-maskable.svg"]) {
      const response = await request.get(appUrl(`${path}?v=kinlume-2`));
      expect(response).toBeOK();
      expect(response.headers()["content-type"]).toContain("image/svg+xml");
      const svg = await response.text();
      expect(svg).toContain("Kinlume");
      expect(svg).not.toMatch(retiredBrand);
      expect(svg.match(/<path\b/gu)).toHaveLength(Object.values(KINLUME_SYMBOL_PATHS).length);
      for (const geometry of Object.values(KINLUME_SYMBOL_PATHS)) expect(svg).toContain(`d="${geometry}"`);
    }

    for (const [path, width, height] of [
      ["/icon-192.png", 192, 192], ["/icon-512.png", 512, 512],
      ["/icon-maskable-512.png", 512, 512], ["/apple-touch-icon.png", 180, 180],
      ["/kinlume-social.png", 1200, 630],
    ] as const) {
      const response = await request.get(appUrl(`${path}?v=kinlume-2`));
      expect(response).toBeOK();
      expect(response.headers()["content-type"]).toContain("image/png");
      const bytes = await response.body();
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(bytes.readUInt32BE(16), `${path} width`).toBe(width);
      expect(bytes.readUInt32BE(20), `${path} height`).toBe(height);
    }
  });
});
