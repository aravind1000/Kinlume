import { expect, test } from "@playwright/test";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { appUrl, isolatedClientIp, openInvitedSignup, trustedBrowserHeaders } from "./support/nexus";
import { deliverCapturedEmails } from "./support/captured-email";

const emailCapturePath = path.resolve(process.cwd(), ".nexus-data", "email-capture", "messages.jsonl");

async function capturedVerificationToken(email: string): Promise<string | undefined> {
  await deliverCapturedEmails();
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      const records = (await readFile(emailCapturePath, "utf8"))
        .split(/\r?\n/)
        .filter(Boolean)
        .flatMap((line) => {
          try { return [JSON.parse(line) as { to?: string; text?: string }]; } catch { return []; }
        });
      const record = records.reverse().find((item) => item.to === email && item.text?.includes("/verify-email?token="));
      const encoded = record?.text?.match(/\/verify-email\?token=([^\s]+)/)?.[1];
      if (encoded) return decodeURIComponent(encoded);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}

test.describe("conversational onboarding", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Onboarding behavior is covered once; mobile layout is covered separately.");
  });

  test("collects identity, direction, capabilities, exchange, preferences, and a structured preview", async ({ page }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "This journey creates and then removes one isolated onboarding account.");
    const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
    test.skip(!databaseUrl, "Set NEXUS_TEST_DATABASE_URL to the disposable database used by the E2E server so cleanup is guaranteed.");
    if (!databaseUrl) return;
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `qa-onboarding-${marker}@nexus.test`;
    const currentGoal = `Build a dependable AI collaboration product ${marker}`;
    const yearlyGoal = `Launch a useful beta with thoughtful collaborators ${marker}`;
    const project = `AI-native relationship discovery network ${marker}`;
    const skill = `TypeScript systems ${marker}`;
    const softSkill = `Clear technical writing ${marker}`;
    const offer = `Backend architecture review ${marker}`;
    const need = `Product design collaboration ${marker}`;
    const interest = `Humane applied AI ${marker}`;
    const graphNames = [currentGoal, yearlyGoal, skill, softSkill, offer, need, interest];
    let userId: string | undefined;
    let verificationToken: string | undefined;

    try {
      if (process.env.EMAIL_PROVIDER === "capture") {
        await unlink(emailCapturePath).catch((error: unknown) => {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        });
      }
      await page.context().setExtraHTTPHeaders(trustedBrowserHeaders(isolatedClientIp(testInfo, `registration-${marker}`)));
      await openInvitedSignup(page);
      await page.getByLabel("First name").fill("QA");
      await page.getByLabel("Last name").fill("Explorer");
      await page.getByLabel("Email address").fill(email);
      await page.getByLabel("Create password").fill("NexusTest123!");
      await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
      await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
      const registrationPromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/auth/register") && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Start discovering" }).click();
      const registration = await registrationPromise;
      expect(registration.ok(), `Registration returned HTTP ${registration.status()}`).toBe(true);
      const registrationPayload = (await registration.json()) as {
        data: { user: { id: string }; developmentVerificationToken?: string };
      };
      userId = registrationPayload.data.user.id;
      verificationToken = registrationPayload.data.developmentVerificationToken
        ?? await capturedVerificationToken(email);
      expect(verificationToken, "The development response or test email capture must provide the verification link").toBeTruthy();
      await page.waitForURL((url) => url.pathname === "/verify-email");

      for (const protectedPath of [
        "/api/discover?limit=1",
        "/api/conversations?limit=1",
        "/api/opportunities?limit=1",
      ]) {
        const denied = await page.request.get(appUrl(protectedPath));
        expect(denied.status(), `${protectedPath} should require a verified email`).toBe(403);
        expect((await denied.json()) as object).toMatchObject({ error: { code: "EMAIL_VERIFICATION_REQUIRED" } });
      }
      const prematureOnboarding = await page.request.post(appUrl("/api/onboarding"), {
        data: {},
        headers: { origin: new URL(appUrl("/")).origin },
      });
      expect(prematureOnboarding.status()).toBe(403);
      expect((await prematureOnboarding.json()) as object).toMatchObject({ error: { code: "EMAIL_VERIFICATION_REQUIRED" } });

      const verificationPromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/auth/verify-email") && response.request().method() === "POST",
      );
      await page.goto(appUrl(`/verify-email?token=${encodeURIComponent(verificationToken ?? "")}`));
      const verified = await verificationPromise;
      expect(verified.ok(), `Email verification returned HTTP ${verified.status()}`).toBe(true);
      await expect(page.getByRole("heading", { level: 1, name: "Your email is verified." })).toBeVisible();
      await expect(page.getByRole("link", { name: "Continue now" })).toHaveAttribute("href", "/onboarding");
      await page.waitForURL((url) => url.pathname === "/onboarding");

      await expect(page.getByRole("heading", { level: 1, name: "Let's discover who you should meet." })).toBeVisible();
      await expect(page.getByLabel(/First name/)).toHaveValue("QA");
      await expect(page.getByLabel(/Last name/)).toHaveValue("Explorer");
      await page.getByLabel(/First name/).fill("Aravind");
      await page.getByLabel(/Last name/).fill("Rao");
      await page.getByLabel(/City or region/).fill("Bengaluru, India");
      await page.getByLabel("Languages").fill("English, Hindi, Telugu");
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "What is pulling you forward?" })).toBeVisible();
      await page.getByLabel(/focused on right now/).fill(currentGoal);
      await page.getByLabel(/make this year meaningful/).fill(yearlyGoal);
      await page.getByLabel(/building or exploring/).fill(project);
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "What do you bring to the room?" })).toBeVisible();
      await page.getByLabel("Technical or craft skills").fill(skill);
      await page.getByLabel("Human skills").fill(softSkill);
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "Where could reciprocity happen?" })).toBeVisible();
      await page.getByLabel(/What would you gladly offer/).fill(offer);
      await page.getByLabel(/What would move you forward/).fill(need);
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "How should connection feel?" })).toBeVisible();
      await page.getByLabel("Interests and curiosity").fill(interest);
      await page.getByRole("button", { name: "Mentorship" }).click();
      await page.getByLabel(/Default field visibility/).selectOption("PUBLIC");
      await page.getByRole("button", { name: "Continue" }).click();

      await expect(page.getByRole("heading", { level: 1, name: "Your Kinlume is ready to take shape." })).toBeVisible();
      for (const signal of [currentGoal, skill, need, offer, interest]) {
        await expect(page.getByText(signal, { exact: true })).toBeVisible();
      }
      await expectAccessibleSmoke(page);
      await expectNoHorizontalOverflow(page);

      const onboardingPromise = page.waitForResponse((response) =>
        response.url().endsWith("/api/onboarding") && response.request().method() === "POST",
      );
      const initialHomePaths = [
        "/api/me",
        "/api/discover?view=recommended&limit=6",
        "/api/opportunities?limit=4",
        "/api/circles?limit=4",
        "/api/constellations?limit=1",
        "/api/events?view=attending&limit=3",
      ];
      const initialHomeResponses = Promise.all(initialHomePaths.map((pathname) => page.waitForResponse((response) =>
        response.url() === appUrl(pathname) && response.request().method() === "GET",
      )));
      await page.getByRole("button", { name: "Show me who I should meet" }).click();
      const onboarding = await onboardingPromise;
      expect(onboarding.ok(), `Onboarding returned HTTP ${onboarding.status()}`).toBe(true);

      // Follow onboarding's own navigation, then finish dashboard requests
      // before deleting the fixture whose discovery request writes analytics.
      await page.waitForURL((url) => url.pathname === "/home");
      await expect(page.getByRole("heading", { level: 1, name: /^(?:Good (?:morning|afternoon|evening)|Good to see you), Aravind\.$/ })).toBeVisible();
      for (const response of await initialHomeResponses) {
        expect(response.ok(), `Initial Home request returned HTTP ${response.status()}: ${new URL(response.url()).pathname}`).toBe(true);
        expect(await response.finished()).toBeNull();
      }

      const ownProfile = await page.request.get(appUrl("/api/me"));
      expect(ownProfile).toBeOK();
      expect((await ownProfile.json()) as object).toMatchObject({
        data: {
          user: {
            id: userId,
            onboardingCompleted: true,
            emailVerifiedAt: expect.any(String),
            profile: { firstName: "Aravind", lastName: "Rao", city: "Bengaluru, India" },
            preference: { anonymousIntroductions: false },
          },
        },
      });
      const privacy = await prisma.profileFieldPrivacy.findMany({ where: { userId }, select: { field: true, visibility: true } });
      for (const field of ["location", "languages", "currentFocus", "currentBuilding", "currentExploring", "bio", "ageRange", "avatarUrl"]) {
        expect(privacy, `${field} must honor the visibility chosen during signup`).toContainEqual({ field, visibility: "PUBLIC" });
      }
    } finally {
      if (userId) {
        if (!page.isClosed()) await page.goto("about:blank");
        await prisma.$transaction(async (tx) => {
          await tx.analyticsEvent.deleteMany({ where: { userId } });
          await tx.aIRequest.deleteMany({ where: { userId } });
          await tx.auditLog.deleteMany({ where: { OR: [{ actorId: userId }, { targetUserId: userId }] } });
          await tx.emailDelivery.deleteMany({ where: { userId } });
          await tx.user.deleteMany({ where: { id: userId } });
          await tx.goal.deleteMany({ where: { name: { in: graphNames }, users: { none: {} } } });
          await tx.skill.deleteMany({ where: { name: { in: graphNames }, users: { none: {} }, opportunities: { none: {} } } });
          await tx.interest.deleteMany({ where: { name: { in: graphNames }, users: { none: {} } } });
          await tx.need.deleteMany({ where: { name: { in: graphNames }, users: { none: {} } } });
          await tx.offer.deleteMany({ where: { name: { in: graphNames }, users: { none: {} } } });
        });
      }
      await prisma.$disconnect();
      if (process.env.EMAIL_PROVIDER === "capture") {
        await unlink(emailCapturePath).catch((error: unknown) => {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        });
      }
    }
  });
});
