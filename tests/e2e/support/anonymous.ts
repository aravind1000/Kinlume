import { expect, type Page, type TestInfo } from "@playwright/test";
import { APP_ORIGIN, appUrl } from "./nexus";

export type AnonymousIntroductionDto = {
  id: string;
  status: "PENDING" | "ACCEPTED" | "DECLINED" | "EXPIRED" | "ENDED" | "REVEALED" | "BLOCKED";
  relationshipType: string;
  sharedContext: string;
  durationMinutes: number;
  requestExpiresAt: string;
  conversationId?: string;
  direction?: "SENT" | "RECEIVED";
};

type MatchListDto = {
  matches: Array<{ id: string; candidate: { id: string } }>;
};

export function isSafeAnonymousMutationDatabaseUrl(value: string): boolean {
  try {
    const database = new URL(value);
    const loopback = ["127.0.0.1", "localhost", "[::1]"];
    const query = [...database.searchParams];
    return ["postgres:", "postgresql:"].includes(database.protocol)
      && loopback.includes(database.hostname)
      && database.pathname === "/nexus_test"
      && (query.length === 0 || (query.length === 1 && query[0]![0] === "schema" && query[0]![1] === "public"));
  } catch {
    return false;
  }
}

export function isAnonymousMutationSupervisorOwned(value: string | undefined): boolean {
  return value === "1";
}

export function assertAnonymousMutationEnvironment(testInfo: TestInfo): void {
  if (process.env.NEXUS_E2E_MUTATIONS !== "1") {
    throw new Error("Anonymous lifecycle mutations require NEXUS_E2E_MUTATIONS=1.");
  }
  if (!isAnonymousMutationSupervisorOwned(process.env.NEXUS_E2E_EXTERNAL_SERVER)) {
    throw new Error("Anonymous lifecycle mutations require the wrapper-owned external server.");
  }
  if (testInfo.project.name !== "chromium") {
    throw new Error("Anonymous lifecycle mutations must run once in the Chromium project.");
  }
  const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error("NEXUS_TEST_DATABASE_URL is required for anonymous lifecycle journeys.");
  const application = new URL(APP_ORIGIN);
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  const safeApplication = application.protocol === "http:"
    && loopback.includes(application.hostname)
    && application.pathname === "/"
    && !application.username
    && !application.password
    && !application.search
    && !application.hash;
  if (!isSafeAnonymousMutationDatabaseUrl(databaseUrl) || !safeApplication) {
    throw new Error("Anonymous lifecycle mutations require a loopback application and the exact disposable nexus_test database.");
  }
}

export async function enableAnonymousIntroductions(page: Page): Promise<void> {
  const response = await page.request.patch(appUrl("/api/me"), {
    data: { preferences: { anonymousIntroductions: true } },
    headers: { origin: APP_ORIGIN },
  });
  expect(response, "Anonymous introductions should be enabled through the public profile API").toBeOK();
}

export async function findAnonymousMatch(page: Page, recipientId: string): Promise<string> {
  const listResponse = await page.request.get(appUrl("/api/matches?limit=50"));
  expect(listResponse).toBeOK();
  const listPayload = (await listResponse.json()) as { data: MatchListDto };
  const match = listPayload.data.matches.find((item) => item.candidate.id === recipientId);
  expect(match, "The deterministic seed should expose the requested anonymous-introduction pair").toBeDefined();

  const detailResponse = await page.request.get(appUrl(`/api/matches/${encodeURIComponent(match!.id)}`));
  expect(detailResponse).toBeOK();
  const detailPayload = (await detailResponse.json()) as { data: { match: { anonymousIntroductionAvailable?: unknown } } };
  expect(detailPayload.data.match.anonymousIntroductionAvailable).toBe(true);
  return match!.id;
}

export async function createAnonymousIntroductionViaUi(page: Page, matchId: string, sharedContext: string) {
  await page.goto(appUrl(`/matches/${encodeURIComponent(matchId)}`));
  await expect(page.getByRole("button", { name: "Start anonymously" })).toBeVisible();
  await page.getByRole("button", { name: "Start anonymously" }).click();
  const dialog = page.getByRole("dialog", { name: "Start an anonymous introduction" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Purpose").selectOption("COLLABORATION");
  await dialog.getByLabel("Duration").selectOption("15");
  await dialog.getByLabel("Shared context").fill(sharedContext);

  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/anonymous-introductions") && response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Send anonymous request" }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toEqual({
    matchId,
    relationshipType: "COLLABORATION",
    sharedContext,
    durationMinutes: 15,
  });
  const payload = (await response.json()) as { data: { introduction: AnonymousIntroductionDto } };
  expect(payload.data.introduction).toMatchObject({
    status: "PENDING",
    relationshipType: "COLLABORATION",
    sharedContext,
    durationMinutes: 15,
  });
  expect(payload.data.introduction).not.toHaveProperty("conversationId");
  await expect(page.getByText("Anonymous request sent.")).toBeVisible();
  return payload.data.introduction;
}

export async function listAnonymousIntroductions(page: Page): Promise<AnonymousIntroductionDto[]> {
  const response = await page.request.get(appUrl("/api/anonymous-introductions"));
  expect(response).toBeOK();
  const payload = (await response.json()) as { data: { introductions: AnonymousIntroductionDto[] } };
  return payload.data.introductions;
}
