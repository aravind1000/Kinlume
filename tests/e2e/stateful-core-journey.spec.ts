import { expect, test } from "@playwright/test";
import { appUrl, loginViaApi } from "./support/nexus";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { messageAction } from "./support/message-actions";

const MUTATIONS_ENABLED = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(process.env.NEXUS_TEST_DATABASE_URL);
const APPLICATION_MESSAGE = "I can contribute backend architecture experience and would like to discuss the delivery timeline.";

type MatchRecord = { id: string; candidate: { id: string; name: string } };
type IncomingRequest = {
  id: string;
  relationshipType: string;
  reason: string;
  commonGround: string | null;
  message: string | null;
  createdAt: string;
  sender: { id: string };
};
type ActiveConnection = {
  id: string;
  relationshipType: string;
  introduction: string | null;
  connectedAt: string;
  person: { id: string };
  conversation: { id: string; lastMessageAt: string | null } | null;
  viewerFeedback: { rating: string; reason: string | null } | null;
};
type ConversationMessage = { id: string; body: string; senderId: string };

test.describe("stateful core relationship journey", () => {
  test.skip(!MUTATIONS_ENABLED, "Set NEXUS_E2E_MUTATIONS=1 and NEXUS_TEST_DATABASE_URL after seeding the disposable database.");
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "State-changing journeys run once against the deterministic seed.");
  });

  test("founder connects with the seeded designer, designer accepts, and messaging plus feedback persist", async ({ browser }, testInfo) => {
    const founderContext = await browser.newContext();
    const designerContext = await browser.newContext();
    const founderPage = await founderContext.newPage();
    const designerPage = await designerContext.newPage();

    try {
      const founder = await loginViaApi(founderPage, "founder", testInfo);
      const designer = await loginViaApi(designerPage, "designer", testInfo);

      const matchesResponse = await founderPage.request.get(appUrl("/api/discover?view=recommended&limit=20"));
      expect(matchesResponse).toBeOK();
      const matchesPayload = (await matchesResponse.json()) as { data: { matches: MatchRecord[] } };
      const sarahMatch = matchesPayload.data.matches.find((match) => match.candidate.name === "Sarah Chen");
      expect(sarahMatch, "The deterministic seed must include the 93% Aravind/Sarah match").toBeDefined();

      await founderPage.goto(appUrl("/discover"));
      const sarahCard = founderPage.locator("article.person-card").filter({ hasText: "Sarah Chen" });
      await expect(sarahCard).toBeVisible();
      await sarahCard.getByRole("button", { name: "Connect" }).click();
      const connectDialog = founderPage.getByRole("dialog", { name: "Connect with Sarah Chen" });
      await expect(connectDialog).toBeVisible();
      await connectDialog.getByLabel(/Why would you like to meet/).fill(
        "Your product design depth complements my backend architecture work on a thoughtful AI product.",
      );

      const requestCreated = founderPage.waitForResponse((response) =>
        response.url().endsWith(`/api/matches/${sarahMatch!.id}/accept`) && response.request().method() === "POST",
      );
      await connectDialog.getByRole("button", { name: "Send request" }).click();
      expect((await requestCreated).ok()).toBe(true);
      await expect(sarahCard.getByRole("button", { name: "Request sent" })).toBeDisabled();

      const incomingResponse = await designerPage.request.get(appUrl("/api/connections"));
      expect(incomingResponse).toBeOK();
      const incomingPayload = (await incomingResponse.json()) as { data: { incoming: IncomingRequest[] } };
      const incoming = incomingPayload.data.incoming.find((request) => request.sender.id === founder.id);
      expect(incoming, "Sarah should receive Aravind's connection request").toBeDefined();
      expect(Object.keys(incoming!).sort()).toEqual(["commonGround", "createdAt", "id", "message", "reason", "relationshipType", "sender"].sort());
      expect(incoming).not.toHaveProperty("senderId");
      expect(incoming).not.toHaveProperty("receiverId");
      expect(incoming).not.toHaveProperty("status");

      const unreadBeforeResponse = await designerPage.request.get(appUrl("/api/notifications?limit=1"));
      expect(unreadBeforeResponse).toBeOK();
      const unreadBefore = ((await unreadBeforeResponse.json()) as { data: { unreadCount: number } }).data.unreadCount;
      expect(unreadBefore).toBeGreaterThan(0);
      await designerPage.goto(appUrl("/notifications"));
      await expect(designerPage.getByRole("link", { name: `Notifications, ${unreadBefore} unread` })).toBeVisible();
      const notificationsMarked = designerPage.waitForResponse((response) =>
        response.url().endsWith("/api/notifications") && response.request().method() === "PATCH",
      );
      await designerPage.getByRole("button", { name: "Mark all read" }).click();
      expect((await notificationsMarked).ok()).toBe(true);
      await expect(designerPage.getByRole("link", { name: "Notifications, 0 unread" })).toBeVisible();

      await designerPage.goto(appUrl("/connections"));
      const founderRequestRow = designerPage.locator(".connections-list article").filter({ hasText: "Aravind" });
      await expect(founderRequestRow).toBeVisible();
      const acceptedResponsePromise = designerPage.waitForResponse((response) =>
        response.url().endsWith(`/api/connections/requests/${incoming!.id}/accept`) && response.request().method() === "POST",
      );
      await founderRequestRow.getByRole("button", { name: "Accept", exact: true }).click();
      const acceptedResponse = await acceptedResponsePromise;
      expect(acceptedResponse.ok()).toBe(true);
      const acceptedPayload = (await acceptedResponse.json()) as {
        data: { connection: ActiveConnection };
      };
      const { connection } = acceptedPayload.data;
      expect(Object.keys(connection).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"].sort());
      expect(connection.introduction).toContain("Aravind");
      expect(connection.introduction).toContain("Sarah");
      expect(connection.conversation?.id).toBeTruthy();
      const conversationId = connection.conversation?.id;
      if (!conversationId) throw new Error("Accepted connection did not include its direct conversation");
      expect(connection.viewerFeedback).toBeNull();
      expect(connection).not.toHaveProperty("relationship");
      expect(connection).not.toHaveProperty("userAId");
      expect(connection).not.toHaveProperty("userBId");
      expect(connection).not.toHaveProperty("positiveFeedback");
      expect(connection).not.toHaveProperty("negativeFeedback");

      await founderPage.goto(appUrl("/messages"));
      await expect(founderPage.getByRole("button", { name: /Sarah Chen/ }).first()).toBeVisible();
      const messageBody = "E2E check: would Thursday afternoon work for a focused architecture and workflow review?";
      const composer = founderPage.getByPlaceholder("Message Sarah Chen…");
      await composer.fill(messageBody);
      const messageCreated = founderPage.waitForResponse((response) =>
        response.url().endsWith(`/api/conversations/${conversationId}/messages`) && response.request().method() === "POST",
      );
      await founderPage.getByRole("button", { name: "Send message" }).click();
      expect((await messageCreated).ok()).toBe(true);
      await expect(founderPage.locator(".message-stream .message-body").filter({ hasText: messageBody })).toBeVisible();

      const messagesResponse = await designerPage.request.get(
        appUrl(`/api/conversations/${conversationId}/messages?limit=20`),
      );
      expect(messagesResponse).toBeOK();
      const messagesPayload = (await messagesResponse.json()) as { data: { messages: ConversationMessage[] } };
      expect(messagesPayload.data.messages.some((message) => message.senderId === founder.id && message.body === messageBody)).toBe(true);

      const sentMessage = messagesPayload.data.messages.find((message) => message.senderId === founder.id && message.body === messageBody)!;
      const unsentDraft = "A separate next-step draft that must survive message management.";
      const updatedBody = "E2E revised: Friday afternoon works for the architecture and workflow review.";
      await composer.fill(unsentDraft);
      const sentRow = founderPage.locator(".message-row.mine").filter({ hasText: messageBody });
      await messageAction(founderPage, sentRow, "Edit message");
      const editDialog = founderPage.getByRole("dialog", { name: "Edit message", exact: true });
      await editDialog.getByLabel("Message text", { exact: true }).fill(updatedBody);
      const messageEdited = founderPage.waitForResponse((response) => response.url().endsWith(`/api/messages/${sentMessage.id}`) && response.request().method() === "PATCH");
      await editDialog.getByRole("button", { name: "Save changes", exact: true }).click();
      expect((await messageEdited).ok()).toBe(true);
      await expect(editDialog).not.toBeVisible();
      const updatedRow = founderPage.locator(".message-row.mine").filter({ hasText: updatedBody });
      await expect(updatedRow).toBeVisible();
      await expect(composer).toHaveValue(unsentDraft);
      const editedResponse = await designerPage.request.get(appUrl(`/api/conversations/${conversationId}/messages?limit=20`));
      expect(editedResponse).toBeOK();
      expect((await editedResponse.json()).data.messages.find((message: ConversationMessage) => message.id === sentMessage.id)).toMatchObject({ body: updatedBody, editedAt: expect.any(String) });

      await messageAction(founderPage, updatedRow, "Delete message");
      const deleteDialog = founderPage.getByRole("dialog", { name: "Delete message", exact: true });
      await deleteDialog.getByRole("button", { name: "Keep message", exact: true }).click();
      await expect(updatedRow).toBeVisible();
      await messageAction(founderPage, updatedRow, "Delete message");
      const messageDeleted = founderPage.waitForResponse((response) => response.url().endsWith(`/api/messages/${sentMessage.id}`) && response.request().method() === "DELETE");
      await deleteDialog.getByRole("button", { name: "Delete message", exact: true }).click();
      expect((await messageDeleted).ok()).toBe(true);
      await expect(updatedRow).toHaveCount(0);
      await expect(composer).toHaveValue(unsentDraft);
      await founderPage.reload();
      await expect(founderPage.locator(".message-row.mine").filter({ hasText: updatedBody })).toHaveCount(0);
      const deletedResponse = await designerPage.request.get(appUrl(`/api/conversations/${conversationId}/messages?limit=20`));
      expect(deletedResponse).toBeOK();
      expect((await deletedResponse.json()).data.messages.some((message: ConversationMessage) => message.id === sentMessage.id)).toBe(false);

      const founderConnectionsResponse = await founderPage.request.get(appUrl("/api/connections"));
      expect(founderConnectionsResponse).toBeOK();
      const founderConnectionsPayload = (await founderConnectionsResponse.json()) as { data: { connections: ActiveConnection[] } };
      const founderConnection = founderConnectionsPayload.data.connections.find((candidate) => candidate.id === connection.id);
      expect(founderConnection).toBeDefined();
      expect(founderConnection?.person.id).toBe(designer.id);
      expect(founderConnection?.viewerFeedback).toBeNull();
      expect(Object.keys(founderConnection!).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"].sort());
      for (const privateField of ["relationship", "feedback", "positiveFeedback", "negativeFeedback", "userAId", "userBId", "status", "updatedAt"] as const) {
        expect(founderConnection).not.toHaveProperty(privateField);
      }

      const initialReason = "The introduction created a concrete next step.";
      const revisedReason = "The follow-up produced a focused collaboration plan.";
      await founderPage.goto(appUrl("/connections"));
      await founderPage.getByRole("button", { name: "Share private feedback for Sarah Chen" }).click();
      const feedbackDialog = founderPage.getByRole("dialog", { name: "Private feedback for Sarah Chen" });
      await expect(feedbackDialog).toBeVisible();
      await feedbackDialog.getByRole("radio", { name: "Useful", exact: true }).check();
      await feedbackDialog.getByLabel("Reason (optional)").fill(initialReason);
      const feedbackCreated = founderPage.waitForResponse((response) =>
        response.url().endsWith(`/api/connections/${connection.id}/feedback`) && response.request().method() === "POST",
      );
      await feedbackDialog.getByRole("button", { name: "Save private feedback" }).click();
      const feedbackCreatedResponse = await feedbackCreated;
      expect(feedbackCreatedResponse.ok()).toBe(true);
      expect(await feedbackCreatedResponse.json()).toEqual({ data: { feedback: { rating: "USEFUL", reason: initialReason } } });
      await expect(founderPage.getByText("Your private feedback: Useful")).toBeVisible();

      await founderPage.getByRole("button", { name: "Edit private feedback for Sarah Chen" }).click();
      await expect(feedbackDialog.getByRole("radio", { name: "Useful", exact: true })).toBeChecked();
      await expect(feedbackDialog.getByLabel("Reason (optional)")).toHaveValue(initialReason);
      await feedbackDialog.getByRole("radio", { name: "Extremely useful", exact: true }).check();
      await feedbackDialog.getByLabel("Reason (optional)").fill(revisedReason);
      const feedbackEdited = founderPage.waitForResponse((response) =>
        response.url().endsWith(`/api/connections/${connection.id}/feedback`) && response.request().method() === "POST",
      );
      await feedbackDialog.getByRole("button", { name: "Save private feedback" }).click();
      const feedbackEditedResponse = await feedbackEdited;
      expect(feedbackEditedResponse.ok()).toBe(true);
      expect(await feedbackEditedResponse.json()).toEqual({ data: { feedback: { rating: "EXTREMELY_USEFUL", reason: revisedReason } } });

      await founderPage.reload();
      await founderPage.getByRole("button", { name: "Edit private feedback for Sarah Chen" }).click();
      await expect(feedbackDialog.getByRole("radio", { name: "Extremely useful", exact: true })).toBeChecked();
      await expect(feedbackDialog.getByLabel("Reason (optional)")).toHaveValue(revisedReason);
      await founderPage.setViewportSize({ width: 390, height: 844 });
      await expect(founderPage.locator(".mobile-bottom-nav a")).toHaveCount(5);
      await expect(founderPage.getByRole("link", { name: /^Notifications,/ })).toBeVisible();
      await expectNoHorizontalOverflow(founderPage);
      await feedbackDialog.getByRole("button", { name: "Cancel" }).click();

      const peerConnectionsResponse = await designerPage.request.get(appUrl("/api/connections"));
      expect(peerConnectionsResponse).toBeOK();
      const peerConnectionsPayload = (await peerConnectionsResponse.json()) as { data: { connections: ActiveConnection[] } };
      const peerConnection = peerConnectionsPayload.data.connections.find((candidate) => candidate.id === connection.id);
      expect(peerConnection?.person.id).toBe(founder.id);
      expect(peerConnection?.viewerFeedback).toBeNull();
      expect(JSON.stringify(peerConnectionsPayload)).not.toContain(initialReason);
      expect(JSON.stringify(peerConnectionsPayload)).not.toContain(revisedReason);
      await designerPage.goto(appUrl("/connections"));
      await expect(designerPage.getByRole("button", { name: "Share private feedback for Aravind" })).toBeVisible();
      await expect(designerPage.getByText(initialReason)).toHaveCount(0);
      await expect(designerPage.getByText(revisedReason)).toHaveCount(0);
    } finally {
      await founderContext.close();
      await designerContext.close();
    }
  });

  test("founder joins a Circle and applies to an opportunity through real UI actions", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);

    await page.goto(appUrl("/circles"));
    const firstCircle = page.locator("article.circle-card").filter({
      has: page.getByRole("button", { name: "Join Circle" }),
    }).first();
    await expect(firstCircle).toBeVisible();
    const circleName = (await firstCircle.locator("h3").textContent())?.trim();
    expect(circleName).toBeTruthy();
    const circleJoined = page.waitForResponse((response) =>
      /\/api\/circles\/[^/]+\/join$/.test(new URL(response.url()).pathname) && response.request().method() === "POST",
    );
    await firstCircle.getByRole("button", { name: "Join Circle" }).click();
    expect((await circleJoined).ok()).toBe(true);
    const joinedCircle = page.locator("article.circle-card").filter({ hasText: circleName! });
    await expect(joinedCircle.getByRole("button", { name: "Joined" })).toBeDisabled();

    await page.goto(appUrl("/opportunities"));
    const firstOpportunity = page.locator("article.opportunity-card").filter({ hasNotText: /Your listing|Applied/ }).first();
    await expect(firstOpportunity).toBeVisible();
    const opportunityName = (await firstOpportunity.locator("h3").textContent())?.trim();
    expect(opportunityName).toBeTruthy();
    await firstOpportunity.locator("h3 a").click();
    const applicationForm = page.locator(".opportunity-detail-page");
    await expect(applicationForm).toBeVisible();
    await applicationForm.getByRole("textbox", { name: "Application message" }).fill(APPLICATION_MESSAGE);
    const applicationCreated = page.waitForResponse((response) =>
      /\/api\/opportunities\/[^/]+\/apply$/.test(new URL(response.url()).pathname) && response.request().method() === "POST",
    );
    await applicationForm.getByRole("button", { name: "Send application" }).click();
    const applicationResponse = await applicationCreated;
    expect(applicationResponse.ok()).toBe(true);
    const applicationPayload = (await applicationResponse.json()) as { data: { application: { message: string | null } } };
    expect(applicationPayload.data.application.message).toBe(APPLICATION_MESSAGE);
    await page.getByRole("button", { name: "View your applications", exact: true }).click();
    const appliedOpportunity = page.locator("article.opportunity-card").filter({ hasText: opportunityName! });
    await expect(appliedOpportunity).toBeVisible();
    await appliedOpportunity.locator("h3 a").click();
    await expect(applicationForm.getByRole("heading", { name: "Your application", exact: true })).toBeVisible();
    await expect(applicationForm.getByText(APPLICATION_MESSAGE, { exact: true })).toBeVisible();
  });
});
