// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { attachmentUploadError, parseUploadedMessageAttachment, validPrivateMedia } from "@/components/nexus/message-media-data";
import { MessageReceipt, PrivateMessageMedia } from "@/components/nexus/message-media";
import { adaptConversationMessages } from "@/components/nexus/data-adapters";
import type { ChatAttachment, ChatMessage } from "@/components/nexus/types";

const file: ChatAttachment = { id: "media-pdf", url: "/api/media/media-pdf", mimeType: "application/pdf", fileName: "Project brief.pdf", width: null, height: null, sizeBytes: 1024, altText: "Requirements", position: 0 };
const message: ChatMessage = { id: "sent-1", body: "Hello", time: "Now", createdAt: "2026-10-03T01:00:00.000Z", mine: true, sender: "You", type: "TEXT", edited: false, attachments: [] };
afterEach(cleanup);

describe("private message files", () => {
  it.each(["audio/x-wav", "audio/x-m4a"])("accepts the server-normalized browser MIME alias %s", (type) => {
    expect(attachmentUploadError({ type, size: 100 })).toBeNull();
    expect(attachmentUploadError({ type, size: 15 * 1024 * 1024 + 1 })).toBeTruthy();
  });
  it("accepts bounded Unicode filenames returned by the server", () => {
    expect(validPrivateMedia({ ...file, fileName: `${"\u{1f4c4}".repeat(90)}.pdf` })).toBe(true);
    expect(validPrivateMedia({ ...file, fileName: "a".repeat(201) })).toBe(false);
  });
  it.each(["application/pdf", "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4", "video/mp4", "video/webm"])("accepts bounded %s upload and authenticated metadata", (mimeType) => {
    expect(attachmentUploadError({ type: mimeType, size: 100 })).toBeNull();
    expect(validPrivateMedia({ ...file, mimeType })).toBe(true);
    expect(parseUploadedMessageAttachment({ ...file, mimeType, previewUrl: file.url, expiresAt: "2030-01-01T00:00:00.000Z" })?.mimeType).toBe(mimeType);
  });
  it.each([
    { type: "image/svg+xml", size: 12 }, { type: "text/html", size: 12 }, { type: "application/pdf", size: 0 },
    { type: "application/pdf", size: 10 * 1024 * 1024 + 1 }, { type: "audio/mpeg", size: 15 * 1024 * 1024 + 1 },
    { type: "video/mp4", size: 25 * 1024 * 1024 + 1 }, { type: "image/jpeg", size: 8 * 1024 * 1024 + 1 },
  ])("rejects unsupported, empty, or oversized upload %j", (input) => expect(attachmentUploadError(input)).toBeTruthy());
  it.each([
    { url: "https://external.test/file.pdf" }, { url: "/api/media/another-id" }, { fileName: "../secret.pdf" }, { fileName: "bad\nfile.pdf" },
    { sizeBytes: 10 * 1024 * 1024 + 1 }, { width: 20 }, { height: 10 }, { mimeType: "application/javascript" },
  ])("rejects untrusted message metadata %j", (patch) => expect(validPrivateMedia({ ...file, ...patch })).toBe(false));
  it("never embeds a PDF or routes it through a public optimizer", () => {
    const { container } = render(<PrivateMessageMedia attachment={file} />);
    expect(screen.getByText("Project brief.pdf")).toBeTruthy();
    const download = screen.getByRole("link", { name: "Download PDF" });
    expect(download.getAttribute("href")).toBe(file.url);
    expect(download.getAttribute("download")).toBe(file.fileName);
    expect(container.querySelector("iframe,object,embed,img,[style]")).toBeNull();
  });
  it.each(["audio/mpeg", "video/mp4"] as const)("renders a controlled %s player without autoplay and with a fallback", (mimeType) => {
    const { container } = render(<PrivateMessageMedia attachment={{ ...file, mimeType, fileName: "Meeting" }} />);
    const player = container.querySelector("audio,video")!;
    expect(player.hasAttribute("controls")).toBe(true);
    expect(player.hasAttribute("autoplay")).toBe(false);
    expect(player.getAttribute("preload")).toBe("metadata");
    expect(player.getAttribute("src")).toBe(file.url);
    fireEvent.error(player);
    expect(screen.getByText(/could not be played/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Download/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(container.querySelector("audio,video")?.getAttribute("src")).toBe(`${file.url}?retry=1`);
  });
  it("adapts valid files and rejects external attachments instead of exposing them", () => {
    const input = { ...message, senderId: "me", attachments: [file] };
    expect(adaptConversationMessages({ messages: [input] }, "me")[0]?.attachments).toEqual([file]);
    expect(adaptConversationMessages({ messages: [{ ...input, attachments: [{ ...file, url: "https://example.test" }] }] }, "me")).toEqual([]);
  });
});

describe("truthful message receipts", () => {
  it.each([
    [{}, "Sent", "lucide-check"], [{ deliveredAt: message.createdAt }, "Delivered", "lucide-check-check"], [{ deliveredAt: message.createdAt, readAt: message.createdAt }, "Read", "lucide-circle-user-round"],
  ] as const)("renders receipt state %s", (receipts, label, icon) => {
    const { container } = render(<MessageReceipt message={{ ...message, ...receipts }} />);
    expect(screen.getByLabelText(label)).toBeTruthy();
    expect(container.textContent).toBe("");
    expect(container.querySelector(`.${icon}`)).toBeTruthy();
    expect(Boolean(container.querySelector(".message-delivery.read"))).toBe(label === "Read");
  });
  it("does not display receipts for incoming messages", () => expect(render(<MessageReceipt message={{ ...message, mine: false, readAt: message.createdAt }} />).container.textContent).toBe(""));
  it("does not fabricate read receipts from legacy status, or expose incoming timestamps", () => {
    const adapted = adaptConversationMessages({ messages: [{ ...message, senderId: "me", status: "Read" }, { ...message, id: "incoming", senderId: "peer", deliveredAt: message.createdAt, readAt: message.createdAt }] }, "me");
    expect(adapted[0]).toMatchObject({ deliveredAt: null, readAt: null });
    expect(adapted[1]).toMatchObject({ mine: false, deliveredAt: null, readAt: null });
  });
});
