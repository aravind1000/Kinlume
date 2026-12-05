import { expect, test } from "@playwright/test";
import { APP_ORIGIN, apiData, appUrl, loginViaApi } from "./support/nexus";
import { isSafeAnonymousMutationDatabaseUrl } from "./support/anonymous";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const mutationsEnabled = process.env.NEXUS_E2E_MUTATIONS === "1"
  && Boolean(testDatabaseUrl && isSafeAnonymousMutationDatabaseUrl(testDatabaseUrl));

type HomeMatch = { id: string; status: string; candidate: { id: string; name: string } };

test.describe("Home recommendation actions", () => {
  test.skip(!mutationsEnabled, "Requires the explicitly enabled disposable loopback nexus_test database.");
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Home actions mutate the disposable seed once.");
  });

  test("saving persists across reload and Pass records the decline before advancing to the next person", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const application = new URL(APP_ORIGIN);
    if (!testDatabaseUrl || !isSafeAnonymousMutationDatabaseUrl(testDatabaseUrl)
      || process.env.NEXUS_E2E_EXTERNAL_SERVER !== "1"
      || application.protocol !== "http:"
      || !["127.0.0.1", "localhost", "[::1]"].includes(application.hostname)
      || application.username || application.password || application.pathname !== "/" || application.search || application.hash) {
      throw new Error("Home mutations require the wrapper-owned loopback application and exact disposable nexus_test database.");
    }
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: testDatabaseUrl });
    try {
      const viewer = await loginViaApi(page, "designer", testInfo);
      const recommendationsReady = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/discover" && url.searchParams.get("limit") === "6" && response.request().method() === "GET";
      });
      await page.goto(appUrl("/home"));
      const discoveryResponse = await recommendationsReady;
      expect(discoveryResponse.ok()).toBe(true);
      const discovery = await discoveryResponse.json() as { data: { matches: HomeMatch[] } };
      expect(discovery.data.matches.length, "The disposable designer fixture needs at least two meaningful recommendations").toBeGreaterThanOrEqual(2);
      const firstMatch = discovery.data.matches[0]!;
      const secondMatch = discovery.data.matches[1]!;
      const today = page.getByRole("region", { name: "Today's connection", exact: true });
      const discoverLink = today.getByRole("link", { name: "Discover this connection", exact: true });
      await expect(discoverLink).toHaveAttribute("href", `/matches/${firstMatch.id}`);
      await expect(today.getByRole("heading", { name: firstMatch.candidate.name, exact: true })).toBeVisible();

      const savedResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/matches/${firstMatch.id}/save` && response.request().method() === "POST",
      );
      await today.getByRole("button", { name: "Save for later", exact: true }).click();
      expect((await savedResponse).ok()).toBe(true);
      await expect(today.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
      const saved = await apiData<{ matches: HomeMatch[] }>(await page.request.get(appUrl("/api/matches?view=saved&limit=20")));
      expect(saved.matches.find(({ id }) => id === firstMatch.id)).toMatchObject({ status: "SAVED", candidate: { id: firstMatch.candidate.id } });

      await page.reload();
      await expect(discoverLink).toHaveAttribute("href", `/matches/${firstMatch.id}`);
      await expect(today.getByRole("button", { name: "Saved", exact: true })).toBeDisabled();
      const declinedResponse = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/matches/${firstMatch.id}/decline` && response.request().method() === "POST",
      );
      await today.getByRole("button", { name: "Pass", exact: true }).click();
      const declined = await declinedResponse;
      expect(declined.ok()).toBe(true);
      expect(await declined.json()).toMatchObject({ data: { declined: true } });
      await expect(discoverLink).toHaveAttribute("href", `/matches/${secondMatch.id}`);
      await expect(today.getByRole("heading", { name: secondMatch.candidate.name, exact: true })).toBeVisible();
      await expect(today.getByRole("heading", { name: firstMatch.candidate.name, exact: true })).toHaveCount(0);

      // The only direct database operation is a read proving the UI action was persisted.
      const persisted = await prisma.match.findFirst({
        where: { id: firstMatch.id, userId: viewer.id },
        select: { status: true, declinedAt: true },
      });
      expect(persisted?.status).toBe("DECLINED");
      expect(persisted?.declinedAt).toBeInstanceOf(Date);
      const remainingSaved = await apiData<{ matches: HomeMatch[] }>(await page.request.get(appUrl("/api/matches?view=saved&limit=20")));
      expect(remainingSaved.matches.some(({ id }) => id === firstMatch.id)).toBe(false);
      expect((await page.request.get(appUrl(`/api/matches/${firstMatch.id}`))).status()).toBe(404);
      await page.reload();
      await expect(today).toBeVisible();
      await expect(discoverLink).toHaveAttribute("href", /\/matches\/[^/]+$/u);
      await expect(discoverLink).not.toHaveAttribute("href", `/matches/${firstMatch.id}`);
      const remainingRecommendations = await apiData<{ matches: HomeMatch[] }>(await page.request.get(appUrl("/api/matches?limit=20")));
      expect(remainingRecommendations.matches.some(({ candidate }) => candidate.id === firstMatch.candidate.id)).toBe(false);
    } finally {
      await prisma.$disconnect();
    }
  });
});
