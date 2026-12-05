import { expect, test } from "@playwright/test";
import { appUrl } from "./support/nexus";
import { installCspRecorder } from "./support/csp";

const production = process.env.NEXUS_E2E_PRODUCTION === "1";

test.describe("public document CSP in development and production", () => {
  test("loads and navigates public pages without blocked styles", async ({ page }) => {
    const violations = await installCspRecorder(page);
    const blockedStyles: string[] = [];
    // Shadow-root DevTools styles can report only to the console; recording
    // document events alone missed the development-toolbar regression.
    page.on("console", (message) => {
      if (message.type() === "error" && /inline style.*Content Security Policy/iu.test(message.text())) {
        blockedStyles.push(message.text());
      }
    });

    const response = await page.goto(appUrl("/login"));
    const policy = response?.headers()["content-security-policy"] ?? "";
    expect(policy).toContain("style-src-attr 'none'");
    if (production) {
      expect(policy).not.toContain("'unsafe-inline'");
      expect(policy).not.toContain("'unsafe-eval'");
    } else {
      expect(policy).toContain("style-src-elem 'self' 'unsafe-inline'");
      await expect(page.locator("nextjs-portal")).toBeAttached();
      // Ensure the toolbar has actually inserted and applied its stylesheet.
      await expect.poll(() => page.locator("nextjs-portal style").evaluateAll((styles) =>
        styles.some((style) => (style as HTMLStyleElement).sheet !== null),
      )).toBe(true);
    }
    await expect(page.getByLabel("Email address")).toBeVisible();
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page).toHaveURL(/\/forgot-password$/u);
    await expect(page.getByLabel("Email address")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/login$/u);
    await page.reload();
    await expect(page.getByLabel("Email address")).toBeVisible();
    expect(blockedStyles).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("continues blocking inline attributes and untrusted scripts", async ({ page }) => {
    const violations = await installCspRecorder(page);
    // Inject into the HTML response, so the browser (not Playwright's trusted
    // evaluation context) attempts to execute a parser-inserted script.
    await page.route("**/login", async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      await route.fulfill({
        response,
        body: html.replace("</head>", "<script>document.documentElement.dataset.cspProbeExecuted = 'yes'</script></head>"),
      });
    });
    await page.goto(appUrl("/login"));
    await expect(page.getByLabel("Email address")).toBeVisible();
    await expect.poll(() => violations.some(({ directive }) => directive === "script-src-elem")).toBe(true);

    await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.id = "csp-regression-probe";
      document.body.append(probe);
      probe.setAttribute("style", "color: rgb(1, 2, 3)");
    });

    await expect.poll(() => violations.some(({ directive }) => directive === "style-src-attr")).toBe(true);
    await expect(page.locator("#csp-regression-probe")).not.toHaveCSS("color", "rgb(1, 2, 3)");
    await expect(page.locator("html")).not.toHaveAttribute("data-csp-probe-executed", "yes");

    if (production) {
      await page.evaluate(() => {
        const style = document.createElement("style");
        style.textContent = "#csp-regression-probe { color: rgb(4, 5, 6) }";
        document.head.append(style);
      });
      await expect.poll(() => violations.some(({ directive }) => directive === "style-src-elem")).toBe(true);
      await expect(page.locator("#csp-regression-probe")).not.toHaveCSS("color", "rgb(4, 5, 6)");
    }
  });
});
