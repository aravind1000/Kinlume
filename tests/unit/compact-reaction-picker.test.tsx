// @vitest-environment jsdom
import React, { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompactReactionPicker } from "@/components/nexus/compact-reaction-picker";

afterEach(cleanup);

function Fixture({ busy = false, error = "", selected = false, onReact = vi.fn() }: { busy?: boolean; error?: string; selected?: boolean; onReact?: (emoji: string) => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <><button ref={anchorRef} onClick={() => setOpen((value) => !value)}>React</button><input aria-label="Message" />{open ? <CompactReactionPicker id="test-reactions" anchorRef={anchorRef} reactions={selected ? [{ emoji: "👍", mine: true, count: 1 }] : []} busy={busy} error={error} onReact={onReact} onClose={(restoreFocus) => { setOpen(false); if (restoreFocus) anchorRef.current?.focus(); }} /> : null}</>;
}

describe("compact message reaction picker", () => {
  it("opens a nonmodal six-choice palette without a heading or backdrop", () => {
    const { container } = render(<Fixture />);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const picker = screen.getByRole("dialog", { name: "React to message" });
    expect(picker.getAttribute("aria-modal")).toBe("false");
    expect(within(picker).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Like", "Love", "Laugh", "Celebrate", "Interested", "Thanks"]);
    expect(within(picker).queryByRole("heading")).toBeNull();
    expect(container.querySelector(".dialog-backdrop,.resource-dialog,[style]")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Like" }));
  });

  it("starts on the current reaction and supports arrow, Home, End, and Escape focus", () => {
    render(<Fixture selected />);
    const trigger = screen.getByRole("button", { name: "React" });
    fireEvent.click(trigger);
    const picker = screen.getByRole("dialog", { name: "React to message" });
    expect(screen.getByRole("button", { name: "Like" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(picker, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Love" }));
    fireEvent.keyDown(picker, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Thanks" }));
    fireEvent.keyDown(picker, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Like" }));
    fireEvent.keyDown(picker, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Thanks" }));
    fireEvent.keyDown(picker, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Like" }));
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("sends only the selected supported emoji and permits selecting it again for removal", () => {
    const onReact = vi.fn();
    render(<Fixture selected onReact={onReact} />);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    const selected = screen.getByRole("button", { name: "Like" });
    expect(selected.title).toBe("Remove like reaction");
    fireEvent.click(selected);
    expect(onReact).toHaveBeenCalledExactlyOnceWith("👍");
  });

  it("disables all reactions during persistence and exposes a recoverable error", () => {
    const onReact = vi.fn();
    const { rerender } = render(<Fixture busy onReact={onReact} />);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
    for (const button of within(screen.getByRole("dialog")).getAllByRole("button")) expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    expect(onReact).not.toHaveBeenCalled();
    rerender(<Fixture error="Your reaction could not be saved. Try again." onReact={onReact} />);
    expect(screen.getByRole("alert").textContent).toMatch(/Try again/);
    fireEvent.click(screen.getByRole("button", { name: "Love" }));
    expect(onReact).toHaveBeenCalledExactlyOnceWith("❤️");
  });

  it("dismisses on outside pointer/focus and removes scoped positioning styles", () => {
    render(<Fixture />);
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    expect(document.head.querySelector("style[data-message-popover-style]")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("textbox", { name: "Message" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.head.querySelector("style[data-message-popover-style]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "React" }));
    fireEvent.focusIn(screen.getByRole("textbox", { name: "Message" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
