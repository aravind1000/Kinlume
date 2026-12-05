import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";

async function login(page: Page, email: string, password: string, info: TestInfo) {
  const headers = trustedBrowserHeaders(isolatedClientIp(info, email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers);
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email, password }, headers: { ...headers, origin: APP_ORIGIN } });
  expect(response).toBeOK();
  const cookie = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="));
  const token = cookie?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Isolated message actor has no session cookie");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
}

test("private files, unread badge, toast and true sent/delivered/read transitions", async ({ browser }, info) => {
  test.skip(info.project.name !== "chromium" || process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires the guarded Chromium mutation harness");
  assertAnonymousMutationEnvironment(info);
  if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Message journey requires exactly nexus_test");
  test.setTimeout(150_000);
  const { PrismaClient } = await import("@prisma/client");
  const { hash } = await import("bcryptjs");
  const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL });
  const users: string[] = []; const chats: string[] = [];
  const contexts = [await browser.newContext(), await browser.newContext()];
  const sender = await contexts[0]!.newPage(); const recipient = await contexts[1]!.newPage();
  const senderCsp = await installCspRecorder(sender); const recipientCsp = await installCspRecorder(recipient);
  const errors: string[] = [];
  sender.on("pageerror", (error) => errors.push(error.message)); recipient.on("pageerror", (error) => errors.push(error.message));
  try {
    const marker = crypto.randomUUID().slice(0, 8); const password = "MessageJourney123!";
    const passwordHash = await hash(password, 12); const legal = await currentLegalAcceptanceData(prisma);
    const emails = [`files-sender-${marker}@nexus.test`, `files-recipient-${marker}@nexus.test`];
    for (const [index, email] of emails.entries()) {
      const user = await prisma.user.create({ data: { email, passwordHash, ...legal, referralCode: `FJ-${marker}-${index}`,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
        profile: { create: { firstName: index ? "Recipient" : "Sender", lastName: marker } },
        preference: { create: { readReceipts: true, defaultProfileVisibility: "PUBLIC" } }, notificationSetting: { create: {} },
      } }); users.push(user.id);
    }
    const ordered = [...users].sort();
    const connection = await prisma.connection.create({ data: { userAId: ordered[0]!, userBId: ordered[1]!, relationshipType: "COLLABORATION" } });
    const chat = await prisma.conversation.create({ data: { kind: "DIRECT", status: "ACTIVE", connectionId: connection.id,
      participants: { create: users.map((userId) => ({ userId, status: "ACTIVE" })) },
    } }); chats.push(chat.id);
    await login(sender, emails[0]!, password, info); await login(recipient, emails[1]!, password, info);
    const sharp = (await import("sharp")).default;
    const photo = await sharp({ create: { width: 48, height: 48, channels: 3, background: "#537ca8" } }).png().toBuffer();
    const uploadedPhoto = await apiData<{ object: { url: string } }>(await recipient.request.post(appUrl("/api/uploads"), {
      headers: { origin: APP_ORIGIN }, multipart: { file: { name: "receipt-avatar.png", mimeType: "image/png", buffer: photo } },
    }));
    await sender.goto(appUrl(`/messages?conversation=${chat.id}`));
    await expect(sender.getByRole("textbox", { name: "Write a message" })).toBeEnabled();
    const uploaded = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/attachments`) && response.request().method() === "POST");
    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
    await sender.getByLabel("Add private attachments", { exact: true }).setInputFiles({ name: "Project brief.pdf", mimeType: "application/pdf", buffer: pdf });
    expect((await uploaded).ok()).toBe(true);
    await sender.getByRole("textbox", { name: "Write a message" }).fill("Here is our project brief.");
    const sentResponse = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/messages`) && response.request().method() === "POST");
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    const sentResult = await sentResponse;
    expect(sentResult.ok()).toBe(true);
    const sent = (await sentResult.json() as { data: { message: { id: string; type: string; attachments: { id: string; url: string }[] } } }).data;
    expect(sent.message.type).toBe("FILE");
    const row = sender.locator(`[data-message-id="${sent.message.id}"]`);
    await expect(row.getByLabel("Sent", { exact: true })).toBeVisible();
    expect(await prisma.messageReceipt.count({ where: { messageId: sent.message.id } })).toBe(0);

    // The recipient app can acknowledge an actually fetched message outside
    // the chat, but receiving a message must never create a read receipt.
    await recipient.goto(appUrl("/settings?tab=communication#communication"));
    await expect(recipient.getByRole("button", { name: "More navigation", exact: true })).toBeVisible();
    await expect.poll(async () => (await apiData<{ unreadConversationCount: number }>(await recipient.request.get(appUrl("/api/conversations/unread-count")))).unreadConversationCount).toBe(1);
    await expect.poll(async () => (await prisma.messageReceipt.findUnique({ where: { messageId_userId: { messageId: sent.message.id, userId: users[1]! } } }))?.deliveredAt ?? null).not.toBeNull();
    expect((await prisma.messageReceipt.findUnique({ where: { messageId_userId: { messageId: sent.message.id, userId: users[1]! } } }))?.readAt).toBeNull();
    const bell = await apiData<{ notifications: { type: string }[] }>(await recipient.request.get(appUrl("/api/notifications")));
    expect(bell.notifications.every(({ type }) => type !== "MESSAGE")).toBe(true);
    await recipient.goto(appUrl(`/messages?conversation=${chat.id}`));
    const receiving = recipient.locator(`[data-message-id="${sent.message.id}"]`);
    await expect(receiving.getByRole("link", { name: "Download PDF" })).toBeVisible();
    await expect.poll(async () => Boolean((await prisma.messageReceipt.findUnique({ where: { messageId_userId: { messageId: sent.message.id, userId: users[1]! } } }))?.readAt)).toBe(true);
    await sender.reload();
    await expect(row.getByLabel("Read", { exact: true })).toBeVisible();
    const receipt = row.getByLabel("Read", { exact: true });
    await expect(receipt.locator("img")).toHaveAttribute("src", uploadedPhoto.object.url);
    await expect.poll(() => receipt.locator("img").evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
    await expect(receipt).toHaveText("");
    const rowBounds = await row.boundingBox(); const receiptBounds = await receipt.boundingBox(); const bodyBounds = await row.locator(".message-body").boundingBox();
    expect(receiptBounds!.width).toBeLessThanOrEqual(24);
    expect(rowBounds!.x + rowBounds!.width - receiptBounds!.x - receiptBounds!.width).toBeLessThanOrEqual(24);
    expect(receiptBounds!.y).toBeLessThanOrEqual(bodyBounds!.y + bodyBounds!.height);
    await sender.screenshot({ path: info.outputPath("read-avatar-on-right.png") });
    expect(await recipient.request.patch(appUrl("/api/me"), { data: { fieldPrivacy: { avatarUrl: "PRIVATE" } }, headers: { origin: APP_ORIGIN } })).toBeOK();
    await sender.reload();
    await expect(row.getByLabel("Read", { exact: true })).toBeVisible();
    await expect(row.getByLabel("Read", { exact: true }).locator("img")).toHaveCount(0);
    expect(await recipient.request.patch(appUrl("/api/me"), { data: { fieldPrivacy: { avatarUrl: "PUBLIC" } }, headers: { origin: APP_ORIGIN } })).toBeOK();
    const downloaded = await recipient.request.get(appUrl(sent.message.attachments[0]!.url));
    expect(downloaded).toBeOK(); expect(await downloaded.body()).toEqual(pdf);
    expect(downloaded.headers()["cache-control"]).toContain("no-store");

    // Receipt privacy does not hide delivery or silently mark a viewed message read.
    expect(await recipient.request.patch(appUrl("/api/me"), { data: { preferences: { readReceipts: false } }, headers: { origin: APP_ORIGIN } })).toBeOK();
    const alertReady = recipient.waitForResponse((response) => response.url().endsWith("/api/conversations") && response.request().method() === "GET");
    await recipient.goto(appUrl("/settings?tab=communication#communication"));
    await alertReady;
    const wave = Buffer.alloc(44 + 3200);
    wave.write("RIFF", 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
    wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(16000, 24); wave.writeUInt32LE(32000, 28); wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
    wave.write("data", 36); wave.writeUInt32LE(3200, 40);
    const audioUpload = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/attachments`) && response.request().method() === "POST");
    await sender.getByLabel("Add private attachments", { exact: true }).setInputFiles({ name: "Brief recording.wav", mimeType: "audio/wav", buffer: wave });
    expect((await audioUpload).ok()).toBe(true);
    const audioSent = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/messages`) && response.request().method() === "POST");
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    const audioResult = await audioSent; expect(audioResult.ok()).toBe(true);
    const second = (await audioResult.json() as { data: { message: { id: string; attachments: { url: string }[] } } }).data;
    await expect(recipient.getByRole("complementary", { name: "New message notification" })).toBeVisible({ timeout: 40_000 });
    await recipient.getByRole("link", { name: "Open conversation", exact: true }).click();
    await expect(recipient.locator(`[data-message-id="${second.message.id}"]`)).toBeVisible();
    const audio = recipient.locator(`[data-message-id="${second.message.id}"] audio`);
    await expect(audio).toBeVisible();
    await expect.poll(() => audio.evaluate((node: HTMLAudioElement) => Number.isFinite(node.duration))).toBe(true);
    const range = await recipient.request.get(appUrl(second.message.attachments[0]!.url), { headers: { range: "bytes=0-43" } });
    expect(range.status()).toBe(206); expect(await range.body()).toEqual(wave.subarray(0, 44));
    await expect.poll(async () => (await prisma.messageReceipt.findUnique({ where: { messageId_userId: { messageId: second.message.id, userId: users[1]! } } }))?.deliveredAt ?? null).not.toBeNull();
    expect((await prisma.messageReceipt.findUnique({ where: { messageId_userId: { messageId: second.message.id, userId: users[1]! } } }))?.readAt).toBeNull();
    await sender.reload();
    await expect(sender.locator(`[data-message-id="${second.message.id}"]`).getByLabel("Delivered", { exact: true })).toBeVisible();
    await expect(row.getByLabel("Read", { exact: true })).toHaveCount(0);
    await expect(row.locator(".message-delivery img")).toHaveCount(0);

    // Produce a small real VP8/WebM clip locally, without camera permissions,
    // external fixtures, or merely pretending a container header is playable.
    const clip = await sender.evaluate(async () => {
      const canvas = document.createElement("canvas"); canvas.width = 64; canvas.height = 64;
      const drawing = canvas.getContext("2d");
      if (!drawing) throw new Error("The local video fixture requires a canvas context");
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const chunks: Blob[] = [];
      const done = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = () => reject(new Error("Local video fixture recording failed"));
        recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
      });
      let frame = 0;
      recorder.start();
      const draw = window.setInterval(() => { drawing.fillStyle = frame++ % 2 ? "#0a66c2" : "#173040"; drawing.fillRect(0, 0, 64, 64); }, 40);
      window.setTimeout(() => { window.clearInterval(draw); recorder.stop(); }, 300);
      try { return Array.from(new Uint8Array(await (await done).arrayBuffer())); }
      finally { stream.getTracks().forEach((track) => track.stop()); }
    });
    const videoUpload = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/attachments`) && response.request().method() === "POST");
    await sender.getByLabel("Add private attachments", { exact: true }).setInputFiles({ name: "Progress clip.webm", mimeType: "video/webm", buffer: Buffer.from(clip) });
    expect((await videoUpload).ok()).toBe(true);
    const videoSent = sender.waitForResponse((response) => response.url().endsWith(`/api/conversations/${chat.id}/messages`) && response.request().method() === "POST");
    await sender.getByRole("button", { name: "Send message", exact: true }).click();
    const videoResult = await videoSent; expect(videoResult.ok()).toBe(true);
    const third = (await videoResult.json() as { data: { message: { id: string } } }).data;
    const video = recipient.locator(`[data-message-id="${third.message.id}"] video`);
    await expect(video).toBeVisible({ timeout: 40_000 });
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.videoWidth)).toBe(64);
    await video.evaluate(async (node: HTMLVideoElement) => { node.muted = true; await node.play(); });
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0);
    await recipient.setViewportSize({ width: 390, height: 844 }); await expectNoHorizontalOverflow(recipient);
    expect(errors).toEqual([]);
    expect(senderCsp).toEqual([]); expect(recipientCsp).toEqual([]);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    const objects = await prisma.storageObject.findMany({ where: { ownerId: { in: users } }, select: { objectKey: true, provider: true } });
    await prisma.profile.updateMany({ where: { userId: { in: users } }, data: { avatarStorageObjectId: null, avatarUrl: null } });
    const { getStorageProvider } = await import("../../src/server/providers/storage");
    for (const object of objects) await getStorageProvider(object.provider).remove(object.objectKey);
    await prisma.messageAttachment.deleteMany({ where: { message: { conversationId: { in: chats } } } });
    await prisma.storageObject.deleteMany({ where: { ownerId: { in: users } } });
    await prisma.conversation.deleteMany({ where: { id: { in: chats } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  }
});
