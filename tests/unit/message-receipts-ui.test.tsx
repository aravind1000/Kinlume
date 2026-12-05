// @vitest-environment jsdom
import React, { useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", () => ({ apiRequest: mocks.request }));
import { useDeliveredMessages, useVisibleMessageReads } from "@/components/nexus/use-message-receipts";
import type { ChatMessage } from "@/components/nexus/types";

const message: ChatMessage = { id: "incoming", body: "Hi", time: "Now", createdAt: "2026-10-03T01:00:00.000Z", mine: false, sender: "Peer", type: "TEXT", edited: false, attachments: [] };
function Delivery({ messages = [message] }: { messages?: ChatMessage[] }) { const ack = useDeliveredMessages(); return <button onClick={() => ack("chat-1", messages)}>Fetched messages</button>; }
function Read({ visible = true, onRead }: { visible?: boolean; onRead: (id: string, ids: string[]) => Promise<unknown> }) { const ref = useRef<HTMLDivElement>(null); useVisibleMessageReads({ conversationId: "chat-1", messages: [message, { ...message, id: "offscreen" }, { ...message, id: "mine", mine: true }], visible, streamRef: ref, onRead }); return <div ref={ref} data-testid="stream"><div data-message-id="incoming">Incoming</div><div data-message-id="offscreen">Offscreen</div><div data-message-id="mine">Mine</div></div>; }
beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue({}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
describe("delivery acknowledgments", () => {
  it("only acknowledges exact fetched incoming non-system IDs, deduplicated", async () => {
    render(<Delivery messages={[message, { ...message, id: "mine", mine: true }, { ...message, id: "system", type: "SYSTEM" }]} />);
    fireEvent.click(screen.getByText("Fetched messages"));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-1/delivered", { method: "POST", body: JSON.stringify({ messageIds: ["incoming"] }) });
    fireEvent.click(screen.getByText("Fetched messages"));
    expect(mocks.request).toHaveBeenCalledOnce();
  });
  it("batches at 100 and retries failure on the next fetch", async () => {
    mocks.request.mockRejectedValueOnce(new Error("Offline"));
    render(<Delivery messages={Array.from({ length: 101 }, (_, index) => ({ ...message, id: `id-${index}` }))} />);
    await act(async () => fireEvent.click(screen.getByText("Fetched messages")));
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mocks.request.mock.calls[0]![1].body).messageIds).toHaveLength(100);
    await act(async () => fireEvent.click(screen.getByText("Fetched messages")));
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });
});
describe("visible read acknowledgments", () => {
  function bounds() { vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) { const top = this.dataset.messageId === "offscreen" ? 600 : 20; return { top, bottom: top + (this.dataset.testid ? 300 : 40), height: this.dataset.testid ? 300 : 40, width: 300, left: 0, right: 300, x: 0, y: top, toJSON: () => ({}) }; }); }
  it("reads only viewport-visible incoming message IDs", async () => {
    bounds(); const read = vi.fn().mockResolvedValue({}); render(<Read onRead={read} />);
    await waitFor(() => expect(read).toHaveBeenCalledWith("chat-1", ["incoming"]));
    fireEvent.scroll(screen.getByTestId("stream"));
    expect(read).toHaveBeenCalledOnce();
  });
  it("does not read a hidden/mobile-unselected thread or a background document", async () => {
    bounds(); const read = vi.fn().mockResolvedValue({}); const view = render(<Read visible={false} onRead={read} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(read).not.toHaveBeenCalled();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); view.rerender(<Read onRead={read} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(read).not.toHaveBeenCalled();
  });
});
