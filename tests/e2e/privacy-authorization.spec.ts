import { expect, test } from "@playwright/test";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import {
  assertAnonymousMutationEnvironment,
  createAnonymousIntroductionViaUi,
  enableAnonymousIntroductions,
  findAnonymousMatch,
  listAnonymousIntroductions,
  type AnonymousIntroductionDto,
} from "./support/anonymous";
import { APP_ORIGIN, appUrl, loginViaApi } from "./support/nexus";

type GraphRecord = { visibility: "PRIVATE" | "MATCHING_ONLY" | "CONNECTIONS_ONLY" | "PUBLIC"; goal?: { name: string } };
type CircleRecord = { id: string; name: string; visibility: string };
type EventRecord = { id: string; title: string; circleId: string | null };
type ConstellationRecord = { id: string; objective: string; members: Array<{ userId: string; status: string }> };
type DiscoverRecord = { id: string; candidate: { id: string } };

test.describe("privacy and server-side authorization", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Authorization contracts are browser-independent and run once.");
  });

  test("protected APIs use the standard unauthenticated envelope", async ({ request }) => {
    for (const endpoint of ["/api/me", "/api/discover", "/api/conversations", "/api/opportunities", "/api/circles"]) {
      const response = await request.get(appUrl(endpoint));
      expect(response.status(), `${endpoint} must reject an anonymous request`).toBe(401);
      expect(response.headers()["x-request-id"]).toBeTruthy();
      const payload = (await response.json()) as { error: { code: string; message: string; requestId: string } };
      expect(payload.error).toMatchObject({ code: "UNAUTHENTICATED", message: "Authentication required" });
      expect(payload.error.requestId).toBe(response.headers()["x-request-id"]);
    }
  });

  test("unexpected origins cannot perform state-changing cookie-authenticated requests", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    const response = await page.request.post(appUrl("/api/circles/not-a-real-circle/join"), {
      data: {},
      headers: { origin: "https://attacker.example" },
    });
    expect(response.status()).toBe(400);
    const payload = (await response.json()) as { error: { code: string; message: string } };
    expect(payload.error).toMatchObject({ code: "BAD_REQUEST", message: "Request origin is invalid" });
  });

  test("matching-only fields and discovery visibility are enforced", async ({ browser }, testInfo) => {
    const founderContext = await browser.newContext();
    const designerContext = await browser.newContext();
    const adminContext = await browser.newContext();
    const founderPage = await founderContext.newPage();
    const designerPage = await designerContext.newPage();
    const adminPage = await adminContext.newPage();

    try {
      await loginViaApi(founderPage, "founder", testInfo);
      const designer = await loginViaApi(designerPage, "designer", testInfo);
      const admin = await loginViaApi(adminPage, "admin", testInfo);

      const ownProfileResponse = await designerPage.request.get(appUrl("/api/me"));
      expect(ownProfileResponse).toBeOK();
      const ownProfilePayload = (await ownProfileResponse.json()) as {
        data: { user: { profile: { city: string; country: string }; goals: GraphRecord[] } };
      };
      const matchingOnlyGoals = ownProfilePayload.data.user.goals
        .filter((goal) => goal.visibility === "MATCHING_ONLY")
        .map((goal) => goal.goal?.name)
        .filter((name): name is string => Boolean(name));
      expect(matchingOnlyGoals.length).toBeGreaterThan(0);

      const visibleProfileResponse = await founderPage.request.get(appUrl(`/api/profile/${designer.id}`));
      expect(visibleProfileResponse).toBeOK();
      const visibleProfilePayload = (await visibleProfileResponse.json()) as {
        data: { user: { profile: { city: string | null; country: string | null }; goals: GraphRecord[] } };
      };
      expect(visibleProfilePayload.data.user.profile).toMatchObject({ city: null, country: null });
      expect(visibleProfilePayload.data.user.goals.every((goal) => goal.visibility === "PUBLIC")).toBe(true);
      expect(
        visibleProfilePayload.data.user.goals.some((goal) => matchingOnlyGoals.includes(goal.goal?.name ?? "")),
      ).toBe(false);

      const discoverResponse = await founderPage.request.get(appUrl("/api/discover?view=recommended&limit=50"));
      expect(discoverResponse).toBeOK();
      const discoverBody = (await discoverResponse.json()) as { data: { matches: DiscoverRecord[] } };
      const discoverPayload = JSON.stringify(discoverBody);
      for (const hiddenGoal of matchingOnlyGoals) {
        expect(discoverPayload, `Matching-only goal leaked through discovery: ${hiddenGoal}`).not.toContain(hiddenGoal);
      }
      const designerMatch = discoverBody.data.matches.find((match) => match.candidate.id === designer.id);
      if (process.env.CI) {
        expect(designerMatch, "The freshly seeded CI database must include the founder/designer match").toBeDefined();
      }
      // A developer may have legitimately passed on this recommendation in a
      // long-lived local demo database. Keep the non-mutating privacy suite
      // useful there, while CI and the isolated integration suite exercise the
      // deterministic match-detail contract against fresh database state.
      if (designerMatch) {
        const matchDetailResponse = await founderPage.request.get(appUrl(`/api/matches/${designerMatch.id}`));
        expect(matchDetailResponse).toBeOK();
        const matchDetailPayload = JSON.stringify(await matchDetailResponse.json());
        for (const hiddenGoal of matchingOnlyGoals) {
          expect(matchDetailPayload, `Matching-only goal leaked through match detail: ${hiddenGoal}`).not.toContain(hiddenGoal);
        }
      }

      const hiddenGoalSearch = await founderPage.request.get(
        appUrl(`/api/search?q=${encodeURIComponent(matchingOnlyGoals[0]!)}&limit=20`),
      );
      expect(hiddenGoalSearch).toBeOK();
      const hiddenGoalSearchPayload = (await hiddenGoalSearch.json()) as { data: { people: Array<{ id: string }> } };
      expect(hiddenGoalSearchPayload.data.people.some((person) => person.id === designer.id)).toBe(false);

      const adminOwnResponse = await adminPage.request.get(appUrl("/api/me"));
      expect(adminOwnResponse).toBeOK();
      const adminOwn = (await adminOwnResponse.json()) as {
        data: { user: { discoverable: boolean; discoveryMode: string } };
      };
      const adminIsDiscoverable = adminOwn.data.user.discoverable && adminOwn.data.user.discoveryMode === "VISIBLE";
      if (process.env.CI) {
        expect(adminIsDiscoverable, "The freshly seeded administrator must be outside member discovery").toBe(false);
      }
      const adminProfileResponse = await founderPage.request.get(appUrl(`/api/profile/${admin.id}`));
      expect(adminProfileResponse.status()).toBe(adminIsDiscoverable ? 200 : 404);
    } finally {
      await founderContext.close();
      await designerContext.close();
      await adminContext.close();
    }
  });

  test("an invite-only Circle and its event are visible only to members", async ({ browser }, testInfo) => {
    const founderContext = await browser.newContext();
    const memberContext = await browser.newContext();
    const founderPage = await founderContext.newPage();
    const memberPage = await memberContext.newPage();

    try {
      await loginViaApi(founderPage, "founder", testInfo);
      await loginViaApi(memberPage, "privateCircleMember", testInfo);

      const memberCirclesResponse = await memberPage.request.get(appUrl("/api/circles?q=Women%20Building&limit=20"));
      expect(memberCirclesResponse).toBeOK();
      const memberCirclesPayload = (await memberCirclesResponse.json()) as { data: { circles: CircleRecord[] } };
      const inviteOnlyCircle = memberCirclesPayload.data.circles.find((circle) => circle.name === "Women Building the Future");
      expect(inviteOnlyCircle).toMatchObject({ visibility: "INVITE_ONLY" });

      const outsiderPosts = await founderPage.request.get(appUrl(`/api/circles/${inviteOnlyCircle!.id}/posts`));
      expect(outsiderPosts.status()).toBe(404);
      const memberPosts = await memberPage.request.get(appUrl(`/api/circles/${inviteOnlyCircle!.id}/posts`));
      expect(memberPosts).toBeOK();

      const outsiderEventsResponse = await founderPage.request.get(appUrl("/api/events?limit=30"));
      const memberEventsResponse = await memberPage.request.get(appUrl("/api/events?limit=30"));
      expect(outsiderEventsResponse).toBeOK();
      expect(memberEventsResponse).toBeOK();
      const outsiderEventsPayload = (await outsiderEventsResponse.json()) as { data: { events: EventRecord[] } };
      const memberEventsPayload = (await memberEventsResponse.json()) as { data: { events: EventRecord[] } };
      const privateEvent = memberEventsPayload.data.events.find((event) => event.title === "Inclusive Leadership Roundtable");
      expect(outsiderEventsPayload.data.events.some((event) => event.title === "Inclusive Leadership Roundtable")).toBe(false);
      expect(privateEvent, "The seeded private Circle member should see its event").toBeDefined();

      const outsiderEventDetail = await founderPage.request.get(appUrl(`/api/events/${privateEvent!.id}`));
      expect(outsiderEventDetail.status()).toBe(404);
      const outsiderRsvp = await founderPage.request.post(appUrl(`/api/events/${privateEvent!.id}/rsvp`), {
        data: { status: "RSVP" },
        headers: { origin: APP_ORIGIN },
      });
      expect(outsiderRsvp.status()).toBe(404);
      expect((await outsiderRsvp.json()) as object).toMatchObject({ error: { code: "NOT_FOUND" } });
    } finally {
      await founderContext.close();
      await memberContext.close();
    }
  });

  test("a merely proposed constellation candidate cannot inspect the creator's draft", async ({ page }, testInfo) => {
    const mentor = await loginViaApi(page, "mentor", testInfo);
    const response = await page.request.get(appUrl("/api/constellations"));
    expect(response).toBeOK();
    const payload = (await response.json()) as { data: { constellations: ConstellationRecord[] } };
    expect(
      payload.data.constellations.some((constellation) =>
        constellation.members.some((member) => member.userId === mentor.id && member.status === "PROPOSED"),
      ),
      "PROPOSED is creator-private planning state; only an invitation should expose the constellation",
    ).toBe(false);
  });

  test("a regular user is denied admin metrics while the seeded admin is allowed", async ({ browser }, testInfo) => {
    const userContext = await browser.newContext();
    const adminContext = await browser.newContext();
    const userPage = await userContext.newPage();
    const adminPage = await adminContext.newPage();

    try {
      await loginViaApi(userPage, "founder", testInfo);
      await loginViaApi(adminPage, "admin", testInfo);

      const denied = await userPage.request.get(appUrl("/api/admin/metrics"));
      expect(denied.status()).toBe(403);
      expect((await denied.json()) as object).toMatchObject({ error: { code: "FORBIDDEN" } });

      const allowed = await adminPage.request.get(appUrl("/api/admin/metrics"));
      expect(allowed).toBeOK();
      const metrics = (await allowed.json()) as { data: Record<string, unknown> };
      expect(Object.keys(metrics.data).length).toBeGreaterThan(0);
    } finally {
      await userContext.close();
      await adminContext.close();
    }
  });

  test("the admin page denies a regular user and renders for the seeded admin", async ({ browser }, testInfo) => {
    const userContext = await browser.newContext();
    const adminContext = await browser.newContext();
    const userPage = await userContext.newPage();
    const adminPage = await adminContext.newPage();
    try {
      await loginViaApi(userPage, "founder", testInfo);
      await loginViaApi(adminPage, "admin", testInfo);
      const deniedPage = await userPage.goto(appUrl("/admin"));
      if (new URL(userPage.url()).pathname === "/admin") {
        expect([200, 404]).toContain(deniedPage?.status());
        await expect(userPage.getByRole("heading", { level: 1, name: "This connection doesn't exist." })).toBeVisible();
        await expect(userPage.getByRole("heading", { level: 1, name: "Kinlume Admin" })).toHaveCount(0);
      } else {
        await expect(userPage).toHaveURL(/\/(?:home|login)(?:\?|$)/);
      }

      const adminDashboard = await adminPage.goto(appUrl("/admin"));
      expect(adminDashboard?.status()).toBe(200);
      await expect(adminPage.getByRole("heading", { level: 1, name: "Kinlume Admin." })).toBeVisible();
    } finally {
      await userContext.close();
      await adminContext.close();
    }
  });

  test("an empty authenticated inbox never invents conversations or messages", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    const conversationsResponse = await page.request.get(appUrl("/api/conversations"));
    expect(conversationsResponse).toBeOK();
    const conversationsPayload = (await conversationsResponse.json()) as { data: { conversations: unknown[] } };
    expect(conversationsPayload.data.conversations).toEqual([]);

    await page.goto(appUrl("/messages"));
    await expect(page.getByText("Your first meaningful conversation will appear here.")).toBeVisible();
    await expect(page.getByText("Sarah", { exact: false })).toHaveCount(0);
    await expect(page.getByText("Seed preview", { exact: false })).toHaveCount(0);
  });

  test("an anonymous recipient can decline a redacted request through the public lifecycle", async ({ browser }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Anonymous lifecycle tests run only against the opt-in disposable E2E database.");
    assertAnonymousMutationEnvironment(testInfo);
    testInfo.setTimeout(90_000);
    const senderContext = await browser.newContext();
    const recipientContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    const recipientPage = await recipientContext.newPage();
    const sharedContext = "Compare approaches for a focused community onboarding experiment.";

    try {
      const sender = await loginViaApi(senderPage, "anonymousDeclineSender", testInfo);
      const recipient = await loginViaApi(recipientPage, "anonymousDeclineRecipient", testInfo);
      await Promise.all([enableAnonymousIntroductions(senderPage), enableAnonymousIntroductions(recipientPage)]);
      const matchId = await findAnonymousMatch(senderPage, recipient.id);
      const introduction = await createAnonymousIntroductionViaUi(senderPage, matchId, sharedContext);

      const sent = await listAnonymousIntroductions(senderPage);
      expect(sent).toContainEqual(expect.objectContaining({ id: introduction.id, direction: "SENT", status: "PENDING" }));
      expect(JSON.stringify(sent)).not.toContain(recipient.id);
      expect(JSON.stringify(sent)).not.toMatch(/Diya|Chopra|diya-chopra@nexus\.demo/i);

      await recipientPage.goto(appUrl(`/messages?anonymous-introduction=${encodeURIComponent(introduction.id)}`));
      const card = recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext });
      await expect(card).toBeVisible();
      await expect(card).toContainText("Anonymous member");
      await expect(card).not.toContainText(sender.id);
      await expect(card).not.toContainText("Rahul Bhat");
      await expectNoHorizontalOverflow(recipientPage);

      const responsePromise = recipientPage.waitForResponse((response) =>
        response.url().endsWith(`/api/anonymous-introductions/${introduction.id}/decline`) && response.request().method() === "POST",
      );
      await card.getByRole("button", { name: "Decline anonymous request" }).click();
      const response = await responsePromise;
      expect(response.ok()).toBe(true);
      const payload = (await response.json()) as { data: { introduction: AnonymousIntroductionDto } };
      expect(payload.data.introduction).toMatchObject({ id: introduction.id, status: "DECLINED" });
      await expect(card).toHaveCount(0);

      const terminalSent = await listAnonymousIntroductions(senderPage);
      expect(terminalSent).toContainEqual(expect.objectContaining({ id: introduction.id, direction: "SENT", status: "DECLINED" }));
      expect(JSON.stringify(terminalSent)).not.toMatch(/Diya|Chopra|diya-chopra@nexus\.demo/i);
    } finally {
      await senderContext.close();
      await recipientContext.close();
    }
  });

  test("reporting a pending anonymous request stays separate from blocking or accepting it", async ({ browser }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Anonymous lifecycle tests run only against the opt-in disposable E2E database.");
    assertAnonymousMutationEnvironment(testInfo);
    testInfo.setTimeout(90_000);
    const senderContext = await browser.newContext();
    const recipientContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    const recipientPage = await recipientContext.newPage();
    const sharedContext = "Discuss a safe short collaboration around responsible product research.";

    try {
      await loginViaApi(senderPage, "anonymousReportSender", testInfo);
      const recipient = await loginViaApi(recipientPage, "anonymousReportRecipient", testInfo);
      await Promise.all([enableAnonymousIntroductions(senderPage), enableAnonymousIntroductions(recipientPage)]);
      const matchId = await findAnonymousMatch(senderPage, recipient.id);
      const introduction = await createAnonymousIntroductionViaUi(senderPage, matchId, sharedContext);

      await recipientPage.goto(appUrl(`/messages?anonymous-introduction=${encodeURIComponent(introduction.id)}`));
      const card = recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext });
      await expect(card).toBeVisible();
      await card.getByRole("link", { name: "Report anonymous request" }).click();
      await expect(recipientPage).toHaveURL(new RegExp(`/report\\?anonymousIntroduction=${introduction.id}`));
      await expect(recipientPage.getByRole("heading", { level: 1, name: "Report this anonymous request." })).toBeVisible();
      await expect(recipientPage.getByText("Block this person after reporting")).toHaveCount(0);
      await recipientPage.getByLabel("What happened?").fill("The bounded context should be reviewed without revealing either identity.");
      const reportResponsePromise = recipientPage.waitForResponse((response) =>
        response.url().endsWith("/api/reports") && response.request().method() === "POST",
      );
      await recipientPage.getByRole("button", { name: "Submit private report" }).click();
      const reportResponse = await reportResponsePromise;
      expect(reportResponse.status()).toBe(201);
      expect(reportResponse.request().postDataJSON()).toEqual({
        targetType: "ANONYMOUS_INTRODUCTION",
        targetId: introduction.id,
        reason: "UNSAFE_BEHAVIOR",
        details: "The bounded context should be reviewed without revealing either identity.",
      });
      await expect(recipientPage.getByText("Your report was received.")).toBeVisible();

      const endedAfterReport = await listAnonymousIntroductions(recipientPage);
      expect(endedAfterReport).toContainEqual(expect.objectContaining({ id: introduction.id, direction: "RECEIVED", status: "ENDED" }));
      expect(endedAfterReport.find((item) => item.id === introduction.id)).not.toHaveProperty("conversationId");
      await recipientPage.goto(appUrl(`/messages?anonymous-introduction=${encodeURIComponent(introduction.id)}`));
      const endedCard = recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext });
      await expect(endedCard).toContainText("Ended");
      await expect(endedCard.getByRole("button", { name: /Accept|Block/ })).toHaveCount(0);
    } finally {
      await senderContext.close();
      await recipientContext.close();
    }
  });

  test("anonymous first contact completes accept, messaging, mutual reveal, report, end, and block through public APIs", async ({ browser }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Anonymous lifecycle tests run only against the opt-in disposable E2E database.");
    assertAnonymousMutationEnvironment(testInfo);
    testInfo.setTimeout(120_000);
    const senderContext = await browser.newContext();
    const recipientContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    const recipientPage = await recipientContext.newPage();
    const sharedContext = "Explore a fifteen-minute product validation sprint for accessible learning tools.";

    try {
      const sender = await loginViaApi(senderPage, "anonymousMainSender", testInfo);
      const recipient = await loginViaApi(recipientPage, "anonymousMainRecipient", testInfo);
      await Promise.all([enableAnonymousIntroductions(senderPage), enableAnonymousIntroductions(recipientPage)]);
      const matchId = await findAnonymousMatch(senderPage, recipient.id);
      const introduction = await createAnonymousIntroductionViaUi(senderPage, matchId, sharedContext);

      const sentProjection = await listAnonymousIntroductions(senderPage);
      expect(sentProjection).toContainEqual(expect.objectContaining({ id: introduction.id, direction: "SENT", status: "PENDING" }));
      expect(JSON.stringify(sentProjection)).not.toContain(recipient.id);
      expect(JSON.stringify(sentProjection)).not.toMatch(/Aisha|Khan|aisha-khan@nexus\.demo/i);

      await recipientPage.goto(appUrl(`/messages?anonymous-introduction=${encodeURIComponent(introduction.id)}`));
      const requestCard = recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext });
      await expect(requestCard).toBeVisible();
      await expect(requestCard).toContainText("Anonymous member");
      await expectNoHorizontalOverflow(recipientPage);
      const acceptResponsePromise = recipientPage.waitForResponse((response) =>
        response.url().endsWith(`/api/anonymous-introductions/${introduction.id}/accept`) && response.request().method() === "POST",
      );
      const acceptedAtLowerBound = Date.now();
      await requestCard.getByRole("button", { name: "Accept anonymous request" }).click();
      const acceptResponse = await acceptResponsePromise;
      const acceptedAtUpperBound = Date.now();
      expect(acceptResponse.ok()).toBe(true);
      const acceptPayload = (await acceptResponse.json()) as { data: { introduction: AnonymousIntroductionDto } };
      expect(acceptPayload.data.introduction).toMatchObject({ id: introduction.id, status: "ACCEPTED" });
      const conversationId = acceptPayload.data.introduction.conversationId;
      expect(conversationId).toEqual(expect.any(String));
      await expect(recipientPage).toHaveURL(new RegExp(`/messages\\?conversation=${conversationId}`));
      await expect(recipientPage.getByRole("button", { name: "Conversations" })).toHaveAttribute("aria-pressed", "true");
      await expect(recipientPage.getByText("Identity stays private until both people agree.")).toBeVisible();
      await expectNoHorizontalOverflow(recipientPage);

      const senderConversationResponse = await senderPage.request.get(appUrl(`/api/conversations/${conversationId}`));
      const recipientConversationResponse = await recipientPage.request.get(appUrl(`/api/conversations/${conversationId}`));
      expect(senderConversationResponse).toBeOK();
      expect(recipientConversationResponse).toBeOK();
      const senderConversationPayload = (await senderConversationResponse.json()) as { data: { conversation: Record<string, unknown> } };
      const recipientConversationPayload = (await recipientConversationResponse.json()) as { data: { conversation: Record<string, unknown> } };
      const expectedConversationKeys = ["anonymousExpiresAt", "createdAt", "id", "identityRevealedAt", "kind", "lastMessageAt", "lastReadAt", "muted", "mutedUntil", "participants", "status", "title", "unread"].sort();
      expect(Object.keys(senderConversationPayload.data.conversation).sort()).toEqual(expectedConversationKeys);
      expect(Object.keys(recipientConversationPayload.data.conversation).sort()).toEqual(expectedConversationKeys);
      const conversationExpiresAt = Date.parse(String(senderConversationPayload.data.conversation.anonymousExpiresAt));
      expect(conversationExpiresAt).toBeGreaterThanOrEqual(acceptedAtLowerBound + 15 * 60_000 - 1_000);
      expect(conversationExpiresAt).toBeLessThanOrEqual(acceptedAtUpperBound + 15 * 60_000 + 1_000);
      const preRevealSenderJson = JSON.stringify(senderConversationPayload);
      const preRevealRecipientJson = JSON.stringify(recipientConversationPayload);
      expect(preRevealSenderJson).not.toContain(recipient.id);
      expect(preRevealSenderJson).not.toMatch(/Aisha|Khan|aisha-khan@nexus\.demo/i);
      expect(preRevealRecipientJson).not.toContain(sender.id);
      expect(preRevealRecipientJson).not.toMatch(/Siddharth|Jain|siddharth-jain@nexus\.demo/i);

      const safeMessage = "Which single learner outcome should we validate first?";
      const safeMessageResponsePromise = recipientPage.waitForResponse((response) =>
        response.url().includes(`/api/conversations/${conversationId}/messages`) && response.request().method() === "POST",
      );
      const composer = recipientPage.locator(".message-composer textarea");
      await expect(composer).toBeEnabled();
      await composer.fill(safeMessage);
      await recipientPage.getByRole("button", { name: "Send message" }).click();
      const safeMessageResponse = await safeMessageResponsePromise;
      expect(safeMessageResponse.status()).toBe(201);
      const safeMessagePayload = (await safeMessageResponse.json()) as { data: { message: Record<string, unknown> } };
      expect(Object.keys(safeMessagePayload.data.message).sort()).toEqual(["attachments", "body", "conversationId", "createdAt", "editedAt", "id", "mine", "reactions", "replyToId", "type"].sort());
      expect(safeMessagePayload.data.message.body).toBe(safeMessage);
      expect(JSON.stringify(safeMessagePayload)).not.toContain(sender.id);
      expect(JSON.stringify(safeMessagePayload)).not.toContain(recipient.id);

      const disclosureResponse = await senderPage.request.post(appUrl(`/api/conversations/${conversationId}/messages`), {
        data: { body: "Email me at siddharth@example.com before we reveal.", clientMutationId: crypto.randomUUID() },
        headers: { origin: APP_ORIGIN },
      });
      expect(disclosureResponse.status()).toBe(400);
      expect((await disclosureResponse.json()) as object).toMatchObject({ error: { code: "BAD_REQUEST" } });

      const historyResponse = await senderPage.request.get(appUrl(`/api/conversations/${conversationId}/messages`));
      expect(historyResponse).toBeOK();
      const historyPayload = (await historyResponse.json()) as { data: { messages: Array<Record<string, unknown>>; nextCursor: string | null } };
      expect(historyPayload.data.messages).toHaveLength(1);
      expect(Object.keys(historyPayload.data.messages[0]!).sort()).toEqual(["attachments", "body", "conversationId", "createdAt", "editedAt", "id", "mine", "reactions", "replyToId", "type"].sort());
      expect(JSON.stringify(historyPayload)).not.toContain(sender.id);

      await senderPage.goto(appUrl(`/messages?conversation=${conversationId}`));
      const firstRevealResponsePromise = senderPage.waitForResponse((response) =>
        response.url().endsWith(`/api/conversations/${conversationId}/reveal`) && response.request().method() === "POST",
      );
      await senderPage.getByRole("button", { name: "Reveal identity" }).click();
      const firstReveal = await firstRevealResponsePromise;
      expect(firstReveal.ok()).toBe(true);
      expect(await firstReveal.json()).toEqual({ data: { consented: true, revealed: false } });
      await expect(senderPage.getByRole("button", { name: "Reveal identity" })).toHaveText("Reveal requested");
      const oneSidedResponse = await recipientPage.request.get(appUrl(`/api/conversations/${conversationId}`));
      expect(oneSidedResponse).toBeOK();
      expect(JSON.stringify(await oneSidedResponse.json())).not.toContain(sender.id);

      const secondRevealResponsePromise = recipientPage.waitForResponse((response) =>
        response.url().endsWith(`/api/conversations/${conversationId}/reveal`) && response.request().method() === "POST",
      );
      await recipientPage.getByRole("button", { name: "Reveal identity" }).click();
      const secondReveal = await secondRevealResponsePromise;
      expect(secondReveal.ok()).toBe(true);
      expect(await secondReveal.json()).toEqual({ data: { consented: true, revealed: true } });

      const revealedResponse = await senderPage.request.get(appUrl(`/api/conversations/${conversationId}`));
      expect(revealedResponse).toBeOK();
      const revealedPayload = (await revealedResponse.json()) as { data: { conversation: { participants: Array<Record<string, unknown>>; identityRevealedAt: string; anonymousExpiresAt: null } } };
      expect(revealedPayload.data.conversation.identityRevealedAt).toEqual(expect.any(String));
      expect(revealedPayload.data.conversation.anonymousExpiresAt).toBeNull();
      for (const participant of revealedPayload.data.conversation.participants) {
        const user = participant.user as Record<string, unknown>;
        expect(Object.keys(user).sort()).toEqual(["avatarUrl", "headline", "id", "name"].sort());
      }

      const connectionsResponse = await senderPage.request.get(appUrl("/api/connections"));
      expect(connectionsResponse).toBeOK();
      const connectionsPayload = (await connectionsResponse.json()) as { data: { connections: Array<{ id: string; person: { id: string }; conversation: { id: string; lastMessageAt: string | null } | null; relationshipType: string; introduction: string | null; connectedAt: string; viewerFeedback: { rating: string; reason: string | null } | null }> } };
      const pairConnections = connectionsPayload.data.connections.filter((connection) => connection.person.id === recipient.id);
      expect(pairConnections).toHaveLength(1);
      const activatedConnection = pairConnections[0]!;
      expect(Object.keys(activatedConnection).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"].sort());
      expect(activatedConnection.conversation?.id).toBe(conversationId);
      expect(activatedConnection.relationshipType).toBe("COLLABORATION");
      expect(activatedConnection.introduction).toBe(sharedContext);
      expect(activatedConnection.viewerFeedback).toBeNull();
      for (const privateField of ["relationship", "feedback", "positiveFeedback", "negativeFeedback", "userAId", "userBId", "status", "updatedAt"] as const) {
        expect(activatedConnection).not.toHaveProperty(privateField);
      }
      for (const participantPage of [senderPage, recipientPage]) {
        const conversationListResponse = await participantPage.request.get(appUrl("/api/conversations"));
        expect(conversationListResponse).toBeOK();
        const conversationListPayload = (await conversationListResponse.json()) as { data: { conversations: Array<{ id: string }> } };
        expect(conversationListPayload.data.conversations.filter((conversation) => conversation.id === conversationId)).toHaveLength(1);
      }

      await recipientPage.goto(appUrl(`/messages?conversation=${conversationId}`));
      await expect(recipientPage.getByText("Identity was revealed by mutual consent.")).toBeVisible();
      await expect(recipientPage.getByRole("button", { name: "End conversation" })).toBeVisible();
      await expect(recipientPage.getByRole("link", { name: "Report anonymous conversation" })).toBeVisible();
      await expect(recipientPage.getByRole("button", { name: "Block anonymous participant" })).toBeVisible();
      await expectNoHorizontalOverflow(recipientPage);

      await recipientPage.getByRole("link", { name: "Report anonymous conversation" }).click();
      await expect(recipientPage.getByRole("heading", { level: 1, name: "Report this anonymous conversation." })).toBeVisible();
      await expect(recipientPage.getByText("Block this person after reporting")).toHaveCount(0);
      await recipientPage.getByLabel("What happened?").fill("Preserve the conversation context for a private safety review.");
      await recipientPage.getByRole("button", { name: "Submit private report" }).click();
      await expect(recipientPage.getByText("Your report was received.")).toBeVisible();

      await recipientPage.goto(appUrl(`/messages?conversation=${conversationId}`));
      await expect(recipientPage.getByRole("button", { name: "End conversation" })).toBeVisible();
      await recipientPage.getByRole("button", { name: "End conversation" }).click();
      const endDialog = recipientPage.getByRole("dialog", { name: "End anonymous conversation?" });
      await expect(endDialog).toBeVisible();
      const endResponsePromise = recipientPage.waitForResponse((response) => response.url().endsWith(`/api/conversations/${conversationId}/end`) && response.request().method() === "POST");
      await endDialog.getByRole("button", { name: "Confirm end conversation" }).click();
      const endResponse = await endResponsePromise;
      expect(endResponse.ok()).toBe(true);
      expect(await endResponse.json()).toEqual({ data: { ended: true } });
      await expect(recipientPage.getByText("This anonymous conversation has ended. Its history and safety actions remain available.")).toBeVisible();

      await recipientPage.getByRole("button", { name: "Block anonymous participant" }).click();
      const blockDialog = recipientPage.getByRole("dialog", { name: "Block anonymous participant?" });
      await expect(blockDialog).toBeVisible();
      const blockResponsePromise = recipientPage.waitForResponse((response) => response.url().endsWith(`/api/conversations/${conversationId}/block`) && response.request().method() === "POST");
      await blockDialog.getByRole("button", { name: "Confirm block participant" }).click();
      const blockResponse = await blockResponsePromise;
      expect(blockResponse.ok()).toBe(true);
      expect(await blockResponse.json()).toEqual({ data: { blocked: true } });
      await expect(recipientPage.getByText("This anonymous participant is blocked. The conversation is ended and remains available for safety review.")).toBeVisible();
    } finally {
      await senderContext.close();
      await recipientContext.close();
    }
  });

  test("anonymous request and active thread remain accessible at desktop and mobile widths", async ({ browser }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Anonymous lifecycle tests run only against the opt-in disposable E2E database.");
    assertAnonymousMutationEnvironment(testInfo);
    testInfo.setTimeout(120_000);
    const senderContext = await browser.newContext();
    const recipientContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    const recipientPage = await recipientContext.newPage();
    const sharedContext = "Compare a bounded community research sprint without sharing identity first.";
    const viewports = [{ name: "desktop", width: 1440, height: 1000 }, { name: "mobile", width: 390, height: 844 }];

    try {
      const sender = await loginViaApi(senderPage, "anonymousBlockSender", testInfo);
      const recipient = await loginViaApi(recipientPage, "anonymousBlockRecipient", testInfo);
      await Promise.all([enableAnonymousIntroductions(senderPage), enableAnonymousIntroductions(recipientPage)]);
      const matchId = await findAnonymousMatch(senderPage, recipient.id);

      await senderPage.goto(appUrl(`/matches/${encodeURIComponent(matchId)}`));
      for (const viewport of viewports) {
        await senderPage.setViewportSize({ width: viewport.width, height: viewport.height });
        const trigger = senderPage.getByRole("button", { name: "Start anonymously" });
        await expect(trigger).toBeVisible();
        await trigger.click();
        const dialog = senderPage.getByRole("dialog", { name: "Start an anonymous introduction" });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel("Purpose").locator("option")).toHaveCount(9);
        await expect(dialog.getByLabel("Duration").locator("option")).toHaveText(["5 minutes", "10 minutes", "15 minutes", "30 minutes"]);
        await expect(dialog.getByText("Identity remains hidden", { exact: false })).toBeVisible();
        await expectAccessibleSmoke(senderPage);
        await expectNoHorizontalOverflow(senderPage);
        await senderPage.screenshot({ path: testInfo.outputPath(`anonymous-dialog-${viewport.name}.png`), fullPage: true });
        await senderPage.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }

      const introduction = await createAnonymousIntroductionViaUi(senderPage, matchId, sharedContext);
      await recipientPage.goto(appUrl(`/messages?anonymous-introduction=${encodeURIComponent(introduction.id)}`));
      for (const viewport of viewports) {
        await recipientPage.setViewportSize({ width: viewport.width, height: viewport.height });
        const card = recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext });
        await expect(card).toBeVisible();
        await expect(card).toContainText("Anonymous member");
        await expect(card).not.toContainText(sender.id);
        await expect(card).not.toContainText("Ananya Desai");
        const accept = card.getByRole("button", { name: "Accept anonymous request" });
        const decline = card.getByRole("button", { name: "Decline anonymous request" });
        await expect(accept).toBeVisible();
        await expect(decline).toBeVisible();
        await expect(card.getByRole("link", { name: "Report anonymous request" })).toBeVisible();
        await expect(card.getByRole("button", { name: "Block anonymous request" })).toBeVisible();
        await accept.focus();
        await expect(accept).toBeFocused();
        await recipientPage.keyboard.press("Tab");
        await expect(decline).toBeFocused();
        await expectAccessibleSmoke(recipientPage);
        await expectNoHorizontalOverflow(recipientPage);
        await recipientPage.screenshot({ path: testInfo.outputPath(`anonymous-request-${viewport.name}.png`), fullPage: true });
      }

      const acceptResponsePromise = recipientPage.waitForResponse((response) =>
        response.url().endsWith(`/api/anonymous-introductions/${introduction.id}/accept`) && response.request().method() === "POST",
      );
      await recipientPage.locator(".anonymous-request-card").filter({ hasText: sharedContext }).getByRole("button", { name: "Accept anonymous request" }).click();
      const acceptResponse = await acceptResponsePromise;
      expect(acceptResponse.ok()).toBe(true);
      const acceptPayload = (await acceptResponse.json()) as { data: { introduction: AnonymousIntroductionDto } };
      const conversationId = acceptPayload.data.introduction.conversationId;
      expect(acceptPayload.data.introduction.status).toBe("ACCEPTED");
      expect(conversationId).toEqual(expect.any(String));
      await expect(recipientPage).toHaveURL(new RegExp(`/messages\\?conversation=${conversationId}`));

      for (const viewport of viewports) {
        await recipientPage.setViewportSize({ width: viewport.width, height: viewport.height });
        const thread = recipientPage.locator(".chat-panel");
        await expect(thread.getByText("Identity stays private until both people agree.")).toBeVisible();
        await expect(thread).not.toContainText(sender.id);
        await expect(thread).not.toContainText("Ananya Desai");
        const reveal = thread.getByRole("button", { name: "Reveal identity" });
        const end = thread.getByRole("button", { name: "End conversation" });
        const report = thread.getByRole("link", { name: "Report anonymous conversation" });
        const block = thread.getByRole("button", { name: "Block anonymous participant" });
        const composer = thread.locator(".message-composer textarea");
        await expect(reveal).toBeVisible();
        await expect(end).toBeVisible();
        await expect(report).toBeVisible();
        await expect(block).toBeVisible();
        await expect(composer).toBeEnabled();
        await reveal.focus();
        await expect(reveal).toBeFocused();
        await recipientPage.keyboard.press("Tab");
        await expect(end).toBeFocused();
        await composer.focus();
        await expect(composer).toBeFocused();
        await expectAccessibleSmoke(recipientPage);
        await expectNoHorizontalOverflow(recipientPage);
        await recipientPage.screenshot({ path: testInfo.outputPath(`anonymous-thread-${viewport.name}.png`), fullPage: true });
      }
    } finally {
      await senderContext.close();
      await recipientContext.close();
    }
  });
});
