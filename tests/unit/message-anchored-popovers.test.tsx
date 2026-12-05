// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageActionMenu } from "@/components/nexus/message-action-menu";
import { messagePopoverPlacement } from "@/components/nexus/use-anchored-message-popover";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.querySelectorAll("script[data-test-nonce]").forEach((script) => script.remove()); });

describe("anchored message popover placement", () => {
  it("sits below and end-aligned to the actual trigger", () => {
    expect(messagePopoverPlacement({ top: 150, bottom: 186, left: 860, right: 896 }, { width: 216, height: 160 }, { top: 0, left: 0, width: 1024, height: 768 })).toEqual({ left: 680, top: 192, width: 216, maxHeight: 568, side: "bottom" });
  });

  it("flips above a trigger near the bottom instead of centering a sheet", () => {
    expect(messagePopoverPlacement({ top: 720, bottom: 756, left: 950, right: 986 }, { width: 216, height: 160 }, { top: 0, left: 0, width: 1024, height: 768 })).toEqual({ left: 770, top: 554, width: 216, maxHeight: 706, side: "top" });
  });

  it("clamps horizontal placement and constrains height for a short mobile viewport", () => {
    expect(messagePopoverPlacement({ top: 104, bottom: 148, left: 8, right: 52 }, { width: 216, height: 260 }, { top: 0, left: 0, width: 320, height: 240 })).toEqual({ left: 8, top: 8, width: 216, maxHeight: 90, side: "top" });
  });

  it("respects pinch zoom / keyboard visual viewport offsets and tiny width", () => {
    const placement = messagePopoverPlacement({ top: 90, bottom: 126, left: 310, right: 346 }, { width: 284, height: 56 }, { top: 60, left: 100, width: 240, height: 240 });
    expect(placement).toEqual({ left: 108, top: 132, width: 224, maxHeight: 160, side: "bottom" });
  });
});

function fixture() {
  const script = document.createElement("script");
  script.nonce = "synthetic-nonce-for-test";
  script.dataset.testNonce = "true";
  document.head.append(script);
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute("role") === "menu") return { x: 0, y: 0, left: 0, right: 216, top: 0, bottom: 160, width: 216, height: 160, toJSON: () => ({}) };
    if (this.getAttribute("aria-label") === "Message actions") return { x: 860, y: 150, left: 860, right: 896, top: 150, bottom: 186, width: 36, height: 36, toJSON: () => ({}) };
    return originalRect.call(this);
  });
  const view = render(<><div data-testid="stream" className="message-stream"><MessageActionMenu label="Message actions" items={[
    { label: "Reply to message", onSelect: vi.fn() },
    { label: "Copy message text", onSelect: vi.fn() },
    { label: "Delete message", danger: true, onSelect: vi.fn() },
  ]} /></div><button type="button">Outside</button></>);
  const trigger = screen.getByRole("button", { name: "Message actions" });
  fireEvent.click(trigger);
  return { ...view, trigger, menu: screen.getByRole("menu") };
}

describe("nonce-safe message popover lifecycle", () => {
  it("positions with the response nonce, never inline style attributes, and cleans rules on Escape", () => {
    const { menu, trigger } = fixture();
    const style = document.querySelector<HTMLStyleElement>("style[data-message-popover-style]");
    expect(style?.nonce).toBe("synthetic-nonce-for-test");
    expect(style?.textContent).toContain("left:680px!important;top:192px!important");
    expect(menu.hasAttribute("style")).toBe(false);
    expect(menu.getAttribute("data-side")).toBe("bottom");
    expect(menu.getAttribute("data-popover-positioned")).toBe("true");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.querySelector("style[data-message-popover-style]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("allows scrolling inside the menu but dismisses when its conversation moves", () => {
    const { menu } = fixture();
    fireEvent.scroll(menu);
    expect(screen.getByRole("menu")).toBe(menu);
    fireEvent.scroll(screen.getByTestId("stream"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.querySelector("style[data-message-popover-style]")).toBeNull();
  });

  it("dismisses outside focus without moving it back to the message", () => {
    fixture();
    const outside = screen.getByRole("button", { name: "Outside" });
    act(() => outside.focus());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("uses the browser top layer and removes its nonce rule on thread unmount", () => {
    const show = vi.fn(function (this: HTMLElement) { this.removeAttribute("popover"); });
    const hide = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "showPopover", { value: show, configurable: true });
    Object.defineProperty(HTMLElement.prototype, "hidePopover", { value: hide, configurable: true });
    try {
      const { unmount } = fixture();
      expect(show).toHaveBeenCalledTimes(1);
      unmount();
      expect(hide).toHaveBeenCalledTimes(1);
      expect(document.querySelector("style[data-message-popover-style]")).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
      Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
    }
  });

  it("repositions an open menu after resizing without duplicating styles", () => {
    const { menu } = fixture();
    vi.stubGlobal("innerWidth", 320);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(document.querySelectorAll("style[data-message-popover-style]")).toHaveLength(1);
    expect(document.querySelector("style[data-message-popover-style]")?.textContent).toContain("left:96px!important");
    expect(menu.hasAttribute("style")).toBe(false);
  });

  it("observes expanding content and releases its observer when closed", () => {
    let notify: ResizeObserverCallback | undefined;
    const disconnect = vi.fn();
    class TestResizeObserver {
      constructor(callback: ResizeObserverCallback) { notify = callback; }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 1; });
    const { menu, unmount } = fixture();
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue({ left: 0, right: 216, top: 0, bottom: 640, width: 216, height: 640 } as DOMRect);
    act(() => notify?.([], {} as ResizeObserver));
    expect(document.querySelector("style[data-message-popover-style]")?.textContent).toContain("max-height:568px!important");
    expect(document.querySelectorAll("style[data-message-popover-style]")).toHaveLength(1);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
