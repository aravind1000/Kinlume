// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn(), pathname: "/home", sound: vi.fn(), enable: vi.fn(), listener: null as null | (() => void) }));
vi.mock("@/components/nexus/api-client", () => ({ apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname }));
vi.mock("@/components/nexus/use-engagement-stream", () => ({ useEngagementStream: () => ({ fallbackActive: false }), useEngagementInvalidation: (_types: string[], listener: () => void) => { mocks.listener = listener; } }));
vi.mock("@/components/nexus/message-sound", async (original) => ({ ...await original<typeof import("@/components/nexus/message-sound")>(), playMessageSound: mocks.sound, enableMessageAudio: mocks.enable }));
import { alertMessageSnapshot, MessageAlerts, MessageSoundPreference } from "@/components/nexus/message-alerts";

let conversation: Record<string, unknown>;
const base = () => ({ id: "chat", unread: true, muted: false, status: "ACTIVE", inbox: { archived: false }, lastMessage: { id: "old", senderId: "peer", type: "TEXT", createdAt: "2026-10-03T00:00:00.000Z" } });
async function tick() { await act(async () => { await vi.advanceTimersByTimeAsync(250); }); }
async function incoming(id = "new") { conversation = { ...conversation, lastMessage: { ...base().lastMessage, id, createdAt: "2026-10-03T01:00:01.000Z" } }; await act(async () => mocks.listener?.()); await tick(); }
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-03T01:00:00.000Z")); vi.clearAllMocks(); localStorage.clear(); mocks.pathname = "/home"; mocks.enable.mockResolvedValue(true); conversation = base();
  mocks.request.mockImplementation(async (path: string) => path === "/api/me" ? { user: { id: "me" } } : { conversations: [conversation] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe("new message alerts", () => {
  it("baselines existing messages, alerts once for new incoming, and never ACKs metadata", async () => {
    render(<MessageAlerts />); await tick(); expect(screen.queryByRole("status")).toBeNull();
    await incoming(); expect(screen.getByRole("status").textContent).toBe("You have a new message.");
    expect(screen.getByRole("link", { name: "Open conversation" }).getAttribute("href")).toBe("/messages?conversation=chat");
    expect(mocks.sound).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Dismiss message notification"));
    await act(async () => mocks.listener?.()); await tick(); expect(screen.queryByRole("status")).toBeNull();
    expect(mocks.request.mock.calls.every(([path]) => path === "/api/me" || path === "/api/conversations")).toBe(true);
  });
  it.each(["muted", "archived", "own", "system", "messages-page"])("does not notify %s", async (reason) => {
    if (reason === "messages-page") mocks.pathname = "/messages";
    render(<MessageAlerts />); await tick();
    if (reason === "muted") conversation.muted = true;
    if (reason === "archived") conversation.inbox = { archived: true };
    conversation.lastMessage = { ...base().lastMessage, id: "new", createdAt: "2026-10-03T01:00:01.000Z", ...(reason === "own" ? { senderId: "me" } : {}), ...(reason === "system" ? { type: "SYSTEM" } : {}) };
    await act(async () => mocks.listener?.()); await tick(); expect(screen.queryByRole("status")).toBeNull();
  });
  it("supports private anonymous DTOs without inspecting or showing identity/content", () => {
    expect(alertMessageSnapshot({ conversations: [{ ...base(), lastMessage: { ...base().lastMessage, senderId: undefined, mine: false } }] }, "me")?.[0]?.eligible).toBe(true);
    expect(alertMessageSnapshot({ conversations: [{ ...base(), lastMessage: { id: "x", body: "private" } }] }, "me")).toEqual([]);
  });
  it("acknowledges complete incoming inbox payloads even if muted, but never marks them read", async () => {
    conversation = { ...base(), kind: "DIRECT", muted: true, inbox: { archived: true }, lastMessage: { ...base().lastMessage, conversationId: "chat", body: "Complete message body", attachments: [] } };
    render(<MessageAlerts />); await tick();
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat/delivered", { method: "POST", body: JSON.stringify({ messageIds: ["old"] }) });
    expect(mocks.request.mock.calls.some(([path]) => path.endsWith("/read"))).toBe(false);
    await act(async () => mocks.listener?.()); await tick();
    expect(mocks.request.mock.calls.filter(([path]) => path.endsWith("/delivered"))).toHaveLength(1);
  });
  it.each(["missing-body", "missing-attachments", "hidden-anonymous", "ended", "wrong-conversation"])("does not acknowledge incomplete or ineligible payload: %s", async (scenario) => {
    conversation = { ...base(), kind: scenario === "hidden-anonymous" ? "ANONYMOUS" : "DIRECT", status: scenario === "ended" ? "ENDED" : "ACTIVE", identityRevealedAt: null, lastMessage: { ...base().lastMessage, conversationId: scenario === "wrong-conversation" ? "other" : "chat", ...(scenario === "missing-body" ? {} : { body: "Message" }), ...(scenario === "missing-attachments" ? {} : { attachments: [] }) } };
    render(<MessageAlerts />); await tick(); expect(mocks.request.mock.calls.some(([path]) => path.endsWith("/delivered"))).toBe(false);
  });
  it("enables sound only via a deliberate action and saves a per-user browser preference", async () => {
    render(<><MessageSoundPreference userId="me" /><MessageAlerts /></>); await tick();
    expect(mocks.enable).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sound off" })));
    expect(mocks.enable).toHaveBeenCalledOnce(); expect(localStorage.getItem("kinlume:message-sound:me")).toBe("on");
    await incoming(); expect(mocks.sound).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sound on" })));
    expect(localStorage.getItem("kinlume:message-sound:me")).toBe("off");
  });
});
