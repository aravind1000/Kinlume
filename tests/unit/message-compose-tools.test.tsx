// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmojiPicker, NewConversationDialog } from "@/components/nexus/message-compose-tools";
import type { ConversationSummary } from "@/components/nexus/types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const conversation = (values: Partial<ConversationSummary> = {}): ConversationSummary => ({ id: "chat-1", kind: "DIRECT", name: "Sarah Chen", initials: "SC", headline: "Product designer", preview: "Hello", accent: "blue", time: "10:30", unread: 0, status: "ACTIVE", avatarUrl: "/uploads/sarah.webp", ...values });

describe("message emoji picker", () => {
  it("searches meaningful keywords, inserts a selected emoji, and closes", () => {
    const onSelect = vi.fn();
    render(<EmojiPicker onSelect={onSelect} />);
    const trigger = screen.getByRole("button", { name: "Insert emoji" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Choose an emoji" })).toBeDefined();
    const search = screen.getByRole("searchbox", { name: "Search emoji" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "thanks" } });
    expect(screen.queryByRole("button", { name: "Rocket" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Folded hands" }));
    expect(onSelect).toHaveBeenCalledWith("🙏");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("supports arrow navigation, Escape, and a fresh search on reopen", () => {
    render(<EmojiPicker onSelect={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Insert emoji" });
    fireEvent.click(trigger);
    const first = screen.getByRole("button", { name: "Grinning face" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Slightly smiling face" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Smiling face with sunglasses" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no-result-word" } });
    expect(screen.getByRole("status").textContent).toContain("No emoji found");
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trigger);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Rocket" })).toBeDefined();
  });

  it("traps focus and closes when the backdrop is clicked", () => {
    render(<EmojiPicker onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Insert emoji" }));
    const last = screen.getByRole("button", { name: "Hammer and wrench" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves by the visible emoji rows after a narrow dialog resizes", () => {
    render(<EmojiPicker onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Insert emoji" }));
    const buttons = Array.from(screen.getByRole("group", { name: "Emoji choices" }).querySelectorAll("button"));
    let columns = 4;
    buttons.forEach((button, index) => {
      vi.spyOn(button, "getBoundingClientRect").mockImplementation(() => {
        const x = (index % columns) * 49;
        const y = Math.floor(index / columns) * 49;
        return { x, y, top: y, left: x, bottom: y + 44, right: x + 44, width: 44, height: 44, toJSON: () => ({}) };
      });
    });
    buttons[1]!.focus();
    fireEvent.keyDown(buttons[1]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[5]);
    fireEvent.keyDown(buttons[5]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[1]);

    columns = 8;
    fireEvent.keyDown(buttons[1]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[9]);
    fireEvent.keyDown(buttons[9]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1]!, { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "End" });
    expect(document.activeElement).toBe(buttons.at(-1));
    fireEvent.keyDown(buttons.at(-1)!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons.at(-1));
  });

  it("keeps single-row filtered emoji navigation in bounds", () => {
    render(<EmojiPicker onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Insert emoji" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rocket" } });
    const rocket = screen.getByRole("button", { name: "Rocket" });
    vi.spyOn(rocket, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, top: 0, left: 0, bottom: 44, right: 44, width: 44, height: 44, toJSON: () => ({}) });
    rocket.focus();
    fireEvent.keyDown(rocket, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rocket);
    fireEvent.keyDown(rocket, { key: "ArrowUp" });
    expect(document.activeElement).toBe(rocket);
  });

  it("does not open a picker while the composer is disabled", () => {
    render(<EmojiPicker onSelect={vi.fn()} disabled />);
    const trigger = screen.getByRole("button", { name: "Insert emoji" }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("new conversation picker", () => {
  it("opens a real supplied conversation with a visible profile photo", () => {
    const onSelect = vi.fn(); const onClose = vi.fn();
    render(<NewConversationDialog open onSelect={onSelect} onClose={onClose} conversations={[conversation()]} />);
    expect(screen.getByRole("dialog", { name: "New message" })).toBeDefined();
    expect(screen.getByRole("img", { name: "Sarah Chen's avatar" }).querySelector("img")?.getAttribute("src")).toBe("/uploads/sarah.webp");
    fireEvent.click(screen.getByRole("button", { name: /Sarah Chen/ }));
    expect(onSelect).toHaveBeenCalledWith("chat-1");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("searches by name and headline, including group conversations", () => {
    render(<NewConversationDialog open onSelect={vi.fn()} onClose={vi.fn()} conversations={[conversation(), conversation({ id: "group", kind: "GROUP", name: "Product launch", headline: "", avatarUrl: undefined })]} />);
    const search = screen.getByRole("searchbox", { name: "Search message recipients" });
    fireEvent.change(search, { target: { value: "DESIGNER" } });
    expect(screen.getByRole("button", { name: /Sarah Chen/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Product launch/ })).toBeNull();
    fireEvent.change(search, { target: { value: "launch" } });
    expect(screen.getByRole("button", { name: /Product launch/ })).toBeDefined();
    expect(screen.getByText("Group conversation")).toBeDefined();
  });

  it("never exposes anonymous or ended sessions through the recipient picker", () => {
    const hidden = [
      conversation({ id: "anonymous", kind: "ANONYMOUS" }),
      conversation({ id: "hidden", identityHidden: true }),
      conversation({ id: "origin", anonymousOrigin: true, identityRevealed: true }),
      conversation({ id: "ended", status: "ENDED" }),
      conversation({ id: "flag", anonymous: true }),
    ];
    render(<NewConversationDialog open onSelect={vi.fn()} onClose={vi.fn()} conversations={hidden} />);
    expect(screen.queryByText("Sarah Chen")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Your conversations start with a connection");
    expect(screen.getByRole("link", { name: /Manage connections/ }).getAttribute("href")).toBe("/connections");
  });

  it("has a useful no-match state and a working connection-management link", () => {
    const onClose = vi.fn();
    render(<NewConversationDialog open onSelect={vi.fn()} onClose={onClose} conversations={[conversation()]} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
    expect(screen.getByRole("status").textContent).toContain("No matching connections");
    const link = screen.getByRole("link", { name: /Manage connections/ });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not render while closed and resets the query when reopened", () => {
    const props = { onSelect: vi.fn(), onClose: vi.fn(), conversations: [conversation()] };
    const view = render(<NewConversationDialog open={false} {...props} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<NewConversationDialog open {...props} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
    view.rerender(<NewConversationDialog open={false} {...props} />);
    view.rerender(<NewConversationDialog open {...props} />);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Sarah Chen")).toBeDefined();
  });
});
