// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageReceipt } from "@/components/nexus/message-media";
import type { ChatMessage, ConversationSummary } from "@/components/nexus/types";

const message: ChatMessage = { id: "message", body: "Hello", time: "Now", createdAt: "2026-10-03T09:00:00.000Z", readAt: "2026-10-03T09:01:00.000Z", deliveredAt: "2026-10-03T09:00:10.000Z", mine: true, sender: "You", type: "TEXT", edited: false, attachments: [] };
const conversation: ConversationSummary = { id: "direct", name: "Casey Reader", initials: "CR", preview: "Hello", time: "Now", unread: 0, accent: "green", kind: "DIRECT", avatarUrl: "/api/media/casey-avatar", anonymousOrigin: false, identityHidden: false };
afterEach(cleanup);

describe("recipient avatar message receipts", () => {
  it("uses only the actual direct recipient photo after an authorized read", () => {
    const { container } = render(<MessageReceipt message={message} conversation={conversation} />);
    const receipt = screen.getByLabelText("Read");
    const image = receipt.querySelector("img")!;
    expect(receipt.title).toBe("Read by Casey Reader");
    expect(image.getAttribute("src")).toBe(conversation.avatarUrl);
    expect(image.getAttribute("width")).toBe("18");
    expect(image.getAttribute("height")).toBe("18");
    expect(image.getAttribute("alt")).toBe("");
    expect(container.textContent).toBe("");
    expect(receipt.querySelector(".lucide-check-check")).toBeNull();
  });

  it("falls back neutrally for absent or failed photos and recovers on a changed photo", () => {
    const { rerender } = render(<MessageReceipt message={message} conversation={conversation} />);
    fireEvent.error(screen.getByLabelText("Read").querySelector("img")!);
    expect(screen.getByLabelText("Read").querySelector("img")).toBeNull();
    expect(screen.getByLabelText("Read").querySelector(".lucide-circle-user-round")).toBeTruthy();
    rerender(<MessageReceipt message={message} conversation={{ ...conversation, avatarUrl: "/api/media/replacement" }} />);
    expect(screen.getByLabelText("Read").querySelector("img")?.getAttribute("src")).toBe("/api/media/replacement");
    rerender(<MessageReceipt message={message} conversation={{ ...conversation, avatarUrl: null }} />);
    expect(screen.getByLabelText("Read").querySelector("img")).toBeNull();
  });

  it.each(["GROUP", "ANONYMOUS"] as const)("does not attach a recipient identity to aggregate or bounded %s receipts", (kind) => {
    render(<MessageReceipt message={message} conversation={{ ...conversation, kind }} />);
    const receipt = screen.getByLabelText("Read");
    expect(receipt.querySelector("img")).toBeNull();
    expect(receipt.title).not.toContain(conversation.name);
  });

  it.each([true, undefined])("fails closed for hidden or unresolved anonymous identity %s", (identityHidden) => {
    render(<MessageReceipt message={message} conversation={{ ...conversation, anonymousOrigin: true, identityHidden }} />);
    expect(screen.queryByLabelText("Read")).toBeNull();
    const sent = screen.getByLabelText("Sent");
    expect(sent.querySelector("img")).toBeNull();
    expect(sent.title).not.toContain(conversation.name);
  });

  it.each(["javascript:alert(1)", "//outside.example/avatar", "https://example.test/bad path", "/bad\\avatar", "data:image/svg+xml,svg"])("rejects unsafe photo URL %s", (avatarUrl) => {
    render(<MessageReceipt message={message} conversation={{ ...conversation, avatarUrl }} />);
    expect(screen.getByLabelText("Read").querySelector("img")).toBeNull();
  });

  it("immediately removes the image when read access is revoked; does not infer it from delivery", () => {
    const { rerender, container } = render(<MessageReceipt message={message} conversation={conversation} />);
    rerender(<MessageReceipt message={{ ...message, readAt: null }} conversation={conversation} />);
    expect(screen.queryByLabelText("Read")).toBeNull();
    expect(screen.getByLabelText("Delivered").querySelector("img")).toBeNull();
    expect(container.querySelector(".lucide-check-check")).toBeTruthy();
    expect(container.textContent).toBe("");
    rerender(<MessageReceipt message={{ ...message, readAt: null, deliveredAt: null }} conversation={conversation} />);
    expect(screen.getByLabelText("Sent").querySelector(".lucide-check")).toBeTruthy();
    rerender(<MessageReceipt message={{ ...message, mine: false }} conversation={conversation} />);
    expect(container.childElementCount).toBe(0);
  });
});
