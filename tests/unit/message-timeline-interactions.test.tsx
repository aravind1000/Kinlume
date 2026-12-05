// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageActionMenu } from "@/components/nexus/message-action-menu";
import { useMessageScroll } from "@/components/nexus/use-message-scroll";
import type { ChatMessage } from "@/components/nexus/types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("compact message action menus", () => {
  it("supports directional keyboard navigation, disabled items, and Escape focus return", () => {
    render(<MessageActionMenu label="Message actions" items={[
      { label: "Reply to message", onSelect: vi.fn() },
      { label: "Unavailable", disabled: true, onSelect: vi.fn() },
      { label: "Copy message text", onSelect: vi.fn() },
      { label: "Report message", href: "/report?message=abc" },
    ]} />);
    const trigger = screen.getByRole("button", { name: "Message actions" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Reply to message" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Copy message text" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Report message" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Reply to message" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Report message" }));
  });

  it("dismisses outside without stealing focus and runs an action after restoring its trigger", () => {
    const action = vi.fn();
    render(<><MessageActionMenu label="Message actions" items={[{ label: "Reply to message", onSelect: action }]} /><button type="button">Outside</button></>);
    const trigger = screen.getByRole("button", { name: "Message actions" });
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "Reply to message" }));
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("opens upward near the end of the visible viewport", () => {
    render(<div className="message-stream"><MessageActionMenu label="Message actions" items={[{ label: "Reply to message", onSelect: vi.fn() }]} /></div>);
    const trigger = screen.getByRole("button", { name: "Message actions" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ top: window.innerHeight - 44, bottom: window.innerHeight - 8, left: 900, right: 936, width: 36, height: 36 } as DOMRect);
    vi.spyOn(trigger.closest(".message-stream")!, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 510 } as DOMRect);
    fireEvent.click(trigger);
    expect(screen.getByRole("menu").getAttribute("data-side")).toBe("top");
  });

  it("keeps an anchored top-layer popover in a short message stream and restores keyboard focus", () => {
    render(<div className="message-stream"><MessageActionMenu label="Message actions" items={[
      { label: "Reply to message", onSelect: vi.fn() },
      { label: "Copy message text", onSelect: vi.fn() },
      { label: "Report message", href: "/report?message=abc" },
    ]} /></div>);
    const trigger = screen.getByRole("button", { name: "Message actions" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ top: 180, bottom: 224, left: 280, right: 324, width: 44, height: 44 } as DOMRect);
    vi.spyOn(trigger.closest(".message-stream")!, "getBoundingClientRect").mockReturnValue({ top: 150, bottom: 275 } as DOMRect);
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu.getAttribute("data-side")).toBe("bottom");
    expect(menu.getAttribute("data-popover-positioned")).toBe("true");
    expect(menu.hasAttribute("style")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Reply to message" }));
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

function message(number: number, mine = false, type = "TEXT"): ChatMessage {
  return { id: `message-${String(number).padStart(3, "0")}`, body: `Message ${number}`, mine, type, sender: "Peer", time: "12:00", createdAt: new Date(Date.UTC(2026, 9, 3, 12, number)).toISOString(), edited: false, attachments: [] };
}

function scrollFixture() {
  const stream = document.createElement("div");
  stream.tabIndex = 0;
  document.body.append(stream);
  Object.defineProperty(stream, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(stream, "clientHeight", { configurable: true, value: 400 });
  stream.scrollTop = 200;
  return stream;
}

describe("reading position and jump to latest", () => {
  it("counts only newly arriving peer messages while preserving the reading position", () => {
    const stream = scrollFixture();
    const ref = { current: stream };
    const { result, rerender, unmount } = renderHook(({ messages }) => useMessageScroll({ streamRef: ref, messages, scope: "chat-one", enabled: true, searchActive: false }), { initialProps: { messages: [message(2), message(3)] } });
    expect(result.current.awayFromLatest).toBe(true);
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [message(1), message(2), message(3)] });
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [message(1), message(2), message(3), message(4), message(5, true), message(6, false, "SYSTEM")] });
    expect(result.current.newMessageCount).toBe(1);
    expect(stream.scrollTop).toBe(200);
    rerender({ messages: [message(1), message(2), message(3), { ...message(4), readAt: "2026-10-03T12:09:00.000Z" }, message(5, true), message(6, false, "SYSTEM")] });
    expect(result.current.newMessageCount).toBe(1);
    act(() => result.current.jumpToLatest());
    expect(stream.scrollTop).toBe(2000);
    expect(result.current.newMessageCount).toBe(0);
    expect(result.current.awayFromLatest).toBe(false);
    expect(document.activeElement).toBe(stream);
    unmount(); stream.remove();
  });

  it("clears received counts on manual bottom scrolling, deletion, and thread changes", () => {
    const stream = scrollFixture();
    const ref = { current: stream };
    const { result, rerender, unmount } = renderHook(({ messages, scope }) => useMessageScroll({ streamRef: ref, messages, scope, enabled: true, searchActive: false }), { initialProps: { messages: [message(1)], scope: "one" } });
    rerender({ messages: [message(1), message(2)], scope: "one" });
    expect(result.current.newMessageCount).toBe(1);
    rerender({ messages: [message(1)], scope: "one" });
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [message(1), message(3)], scope: "one" });
    act(() => { stream.scrollTop = 1600; fireEvent.scroll(stream); });
    expect(result.current.newMessageCount).toBe(0);
    act(() => { stream.scrollTop = 200; fireEvent.scroll(stream); });
    rerender({ messages: [message(1), message(3), message(4)], scope: "one" });
    expect(result.current.newMessageCount).toBe(1);
    rerender({ messages: [message(20)], scope: "two" });
    expect(result.current.newMessageCount).toBe(0);
    unmount(); stream.remove();
  });

  it("does not count the first asynchronous history load, same-time older pages, or search updates as incoming", () => {
    const stream = scrollFixture();
    const ref = { current: stream };
    const { result, rerender, unmount } = renderHook(({ messages, scope, searchActive }) => useMessageScroll({ streamRef: ref, messages, scope, enabled: true, searchActive }), { initialProps: { messages: [] as ChatMessage[], scope: "one", searchActive: false } });
    const latest = message(3);
    rerender({ messages: [message(2), latest], scope: "one", searchActive: false });
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [{ ...message(1), createdAt: latest.createdAt }, message(2), latest], scope: "one", searchActive: false });
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [message(2)], scope: "one:search", searchActive: true });
    rerender({ messages: [message(2), message(4)], scope: "one:search", searchActive: true });
    expect(result.current.newMessageCount).toBe(0);
    rerender({ messages: [message(2), message(3), message(4)], scope: "one", searchActive: false });
    expect(result.current.newMessageCount).toBe(0);
    unmount(); stream.remove();
  });

  it("detaches scroll and media listeners while the conversation is hidden and on unmount", () => {
    const stream = scrollFixture();
    const added = vi.spyOn(stream, "addEventListener");
    const removed = vi.spyOn(stream, "removeEventListener");
    const ref = { current: stream };
    const messages = [message(1)];
    const { rerender, unmount } = renderHook(({ enabled }) => useMessageScroll({ streamRef: ref, messages, scope: "one", enabled, searchActive: false }), { initialProps: { enabled: true } });
    expect(added.mock.calls.map(([type]) => type)).toEqual(["scroll", "load", "loadedmetadata"]);
    rerender({ enabled: false });
    expect(removed.mock.calls.map(([type]) => type)).toEqual(["scroll", "load", "loadedmetadata"]);
    rerender({ enabled: true });
    expect(added).toHaveBeenCalledTimes(6);
    unmount();
    expect(removed).toHaveBeenCalledTimes(6);
    stream.remove();
  });
});
