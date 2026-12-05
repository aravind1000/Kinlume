import { expect, test, type Page } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { apiData, appUrl } from "./support/nexus";

type Catalog = {
  provider: string;
  plans: {
    code: string;
    available: boolean;
    price: { amount: number; currency: string; interval: string } | null;
  }[];
};

const prices = {
  INR: [29_900, 79_900, 249_900], USD: [900, 1_900, 4_900], EUR: [900, 1_900, 4_900],
  GBP: [700, 1_500, 3_900], CAD: [1_200, 2_600, 6_900], AUD: [1_500, 2_900, 7_900],
  SGD: [1_200, 2_600, 6_900], AED: [2_900, 6_900, 17_900], JPY: [1_200, 2_900, 7_900],
} as const;

function planCard(page: Page, name: "Free" | "Pro" | "Elite" | "Business") {
  return page.locator("#pricing").getByRole("article", { name, exact: true });
}

async function expectIndiaPrices(page: Page) {
  await expect(page.getByRole("combobox", { name: "Pricing region", exact: true })).toHaveValue("INR");
  for (const [name, amount] of [["Pro", "₹299.00"], ["Elite", "₹799.00"], ["Business", "₹2,499.00"]] as const) {
    await expect(planCard(page, name)).toContainText(amount);
    await expect(planCard(page, name)).toContainText("INR / month");
  }
}

test.describe("regional plan prices", () => {
  test.use({ locale: "en-US", timezoneId: "Asia/Kolkata" });

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This read-only suite owns its desktop and mobile viewport matrix.");
    test.skip(process.env.PAYMENT_PROVIDER !== "mock", "Fixed catalog assertions require the mock payment provider, never a live charge.");
    page.setDefaultTimeout(12_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test("Indian devices see actual catalog amounts and explicit currency choices survive navigation and reload", async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/plans"
      && new URL(response.url()).searchParams.get("currency") === "INR");
    await page.goto(appUrl("/#pricing"));
    const catalogResponse = await request;
    expect(catalogResponse.ok()).toBe(true);
    const { data: catalog } = await catalogResponse.json() as { data: Catalog };
    expect(catalog.provider).toBe("mock");
    expect(catalog.plans.find((plan) => plan.code === "PRO")?.price).toEqual({ amount: 29_900, currency: "INR", interval: "month" });
    await expectIndiaPrices(page);
    await expect(page.locator("#pricing")).toContainText("Test mode — no payment is collected");
    await expect(page.locator("#pricing")).not.toContainText("Demo plan");

    const region = page.getByRole("combobox", { name: "Pricing region", exact: true });
    for (const [currency, amount] of [["USD", "$9.00"], ["EUR", "€9.00"], ["JPY", "￥1,200"]] as const) {
      const response = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/plans"
        && new URL(item.url()).searchParams.get("currency") === currency);
      await region.selectOption(currency);
      expect((await response).ok()).toBe(true);
      await expect(planCard(page, "Pro")).toContainText(amount);
      await expect(planCard(page, "Pro")).toContainText(`${currency} / month`);
      expect(await page.evaluate(() => localStorage.getItem("kinlume-pricing-currency"))).toBe(currency);
    }
    // JPY has no fractional minor unit: do not display 12 yen for a 1,200-yen plan.
    await expect(planCard(page, "Pro")).not.toContainText("1,200.00");
    await page.reload();
    await expect(region).toHaveValue("JPY");
    await expect(planCard(page, "Pro")).toContainText("￥1,200");
    await page.locator(".marketing-shell header").getByRole("link", { name: "Log in", exact: true }).click();
    await expect(page).toHaveURL(/\/login(?:\?|$)/u);
    await page.goto(appUrl("/#pricing"));
    await expect(region).toHaveValue("JPY");
    await expect(planCard(page, "Pro")).toContainText("￥1,200");
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("the public API provides all nine regional catalogs and rejects unsupported or ambiguous currencies", async ({ request }) => {
    for (const [currency, amounts] of Object.entries(prices)) {
      const catalog = await apiData<Catalog>(await request.get(appUrl(`/api/plans?currency=${currency}`)));
      expect(catalog.provider).toBe("mock");
      expect(catalog.plans).toHaveLength(4);
      expect(catalog.plans.find((plan) => plan.code === "FREE")).toMatchObject({ available: true, price: null });
      for (const [index, code] of ["PRO", "ELITE", "BUSINESS"].entries()) {
        expect(catalog.plans.find((plan) => plan.code === code)).toMatchObject({
          available: true, price: { amount: amounts[index], currency, interval: "month" },
        });
      }
    }
    for (const query of ["currency=BTC", "currency=inr", "currency=", "currency=INR&currency=USD"]) {
      const response = await request.get(appUrl(`/api/plans?${query}`));
      expect(response.status()).toBe(400);
      const error = await response.json() as { error: { code: string } };
      expect(error.error.code).toBe("BAD_REQUEST");
    }
    const defaultCatalog = await apiData<Catalog>(await request.get(appUrl("/api/plans")));
    expect(defaultCatalog.plans.find((plan) => plan.code === "PRO")?.price?.currency).toBe("USD");
  });

  test("pricing remains aligned and keyboard accessible on desktop and narrow mobile screens in both themes", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await page.goto(appUrl("/#pricing"));
    await expectIndiaPrices(page);
    const pricing = page.locator("#pricing");
    const region = page.getByRole("combobox", { name: "Pricing region", exact: true });

    for (const theme of ["light", "dark"] as const) {
      if (await page.locator("html").getAttribute("data-theme") !== theme) {
        await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).click();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
        await region.scrollIntoViewIfNeeded();
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(pricing);
        await expectNonOverlappingControls(pricing);
        await expectAccessibleSmoke(page);
        await expectTextContrast(region);
        await region.focus();
        await expect(region).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(region).not.toBeFocused();
        await pricing.screenshot({ path: testInfo.outputPath(`regional-pricing-${theme}-${width}.png`), animations: "disabled" });
      }
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });
});
