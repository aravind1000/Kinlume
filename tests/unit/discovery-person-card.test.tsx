// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { PersonCard } from "@/components/nexus/cards";
import { NexusApiError } from "@/components/nexus/api-client";
import type { PersonRecommendation } from "@/components/nexus/types";

const person: PersonRecommendation = {
  id: "match/one", receiverId: "person/one", name: "Maya Shah", initials: "MS", avatarUrl: "/api/media/avatar-one", headline: "Product designer building accessible learning tools", location: "Bengaluru", score: 86, building: "A learning tool", lookingFor: "Technical cofounder", canHelpWith: "Product design", reasons: ["Your engineering skills complement Maya's design experience."], tags: ["Product design", "Accessibility", "Research"], accent: "blue", connectionState: "AVAILABLE", anonymousIntroductionAvailable: false,
};

describe("compact discovery people cards", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("uses a compact opt-in layout with real identity, photo and grounded match context", () => {
    const view = render(<PersonCard person={person} presentation="discovery" />);
    const card = screen.getByRole("article", { name: person.name });
    expect(card.getAttribute("data-presentation")).toBe("discovery");
    expect(view.container.querySelector(".person-card")).toBe(card);
    expect(screen.getByRole("heading", { level: 3, name: person.name })).toBeDefined();
    expect(screen.getByLabelText("86 out of 100 match")).toBeDefined();
    expect(screen.getByText("Why you should meet:")).toBeDefined();
    expect(screen.getByText(/Your engineering skills complement/)).toBeDefined();
    expect(screen.getByLabelText("Relevant skills").children).toHaveLength(2);
    expect(screen.queryByText("Research")).toBeNull();
    expect(card.querySelector("img")?.getAttribute("src")).toBe(person.avatarUrl);
    expect(screen.getByRole("link", { name: "View match" }).getAttribute("href")).toBe("/matches/match%2Fone");
    expect(screen.getByRole("link", { name: "Report Maya Shah" }).getAttribute("href")).toBe("/report?user=person%2Fone");
    expect(view.container.querySelector(".score svg")).toBeNull();
    expect(screen.queryByText("Building")).toBeNull();
  });

  it("preserves existing full and compact cards outside discovery", () => {
    const view = render(<PersonCard person={person} />);
    expect(view.container.querySelector(".person-card:not([data-presentation])")).not.toBeNull();
    expect(screen.getByText("Building")).toBeDefined();
    expect(view.container.querySelector(".score svg")).not.toBeNull();
    view.rerender(<PersonCard person={person} compact />);
    expect(view.container.querySelector(".person-card.compact")).not.toBeNull();
    expect(screen.queryByText("Building")).toBeNull();
    expect(view.container.querySelector("[data-presentation='discovery']")).toBeNull();
  });

  it("falls back only when the current authorized avatar fails and retries a changed URL", () => {
    const view = render(<PersonCard person={person} presentation="discovery" />);
    fireEvent.error(view.container.querySelector("img")!);
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByText("MS")).toBeDefined();
    view.rerender(<PersonCard person={{ ...person, avatarUrl: "/api/media/new-avatar" }} presentation="discovery" />);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("/api/media/new-avatar");
  });

  it("does not fabricate missing reasons, tags, photo or online status", () => {
    const view = render(<PersonCard person={{ ...person, reasons: [], tags: [], avatarUrl: undefined, score: Number.NaN }} presentation="discovery" />);
    expect(screen.queryByText("Why you should meet:")).toBeNull();
    expect(screen.queryByLabelText("Relevant skills")).toBeNull();
    expect(screen.queryByLabelText("Online")).toBeNull();
    expect(view.container.querySelector("img")).toBeNull();
    expect(screen.getByLabelText("0 out of 100 match")).toBeDefined();
  });

  it.each([
    ["CONNECTED", "Connected"], ["OUTGOING_PENDING", "Request sent"], ["BLOCKED", "Unavailable"], ["DISMISSED", "Unavailable"],
  ])("does not offer another connection request in state %s", (connectionState, name) => {
    render(<PersonCard person={{ ...person, connectionState }} presentation="discovery" />);
    expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.getByRole("link", { name: "View match" })).toBeDefined();
  });

  it("links an incoming request to the real request review screen", () => {
    render(<PersonCard person={{ ...person, connectionState: "INCOMING_PENDING" }} presentation="discovery" />);
    expect(screen.getByRole("link", { name: "Review request" }).getAttribute("href")).toBe("/connections");
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("persists save and unsave through existing endpoints with parent callbacks", async () => {
    mocks.request.mockResolvedValue({});
    const changed = vi.fn();
    render(<PersonCard person={person} presentation="discovery" onSaveChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Save Maya Shah" }));
    await screen.findByRole("button", { name: "Unsave Maya Shah" });
    expect(mocks.request).toHaveBeenNthCalledWith(1, "/api/matches/match%2Fone/save", { method: "POST" });
    expect(changed).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Unsave Maya Shah" }));
    await screen.findByRole("button", { name: "Save Maya Shah" });
    expect(mocks.request).toHaveBeenNthCalledWith(2, "/api/matches/match%2Fone/save", { method: "DELETE" });
    expect(changed).toHaveBeenLastCalledWith(false);
  });

  it("does not falsely save or hide when the server rejects the request", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Please sign in again.", 401, "UNAUTHORIZED"));
    const changed = vi.fn(); const dismissed = vi.fn();
    render(<PersonCard person={person} presentation="discovery" onSaveChange={changed} onDismiss={dismissed} />);
    fireEvent.click(screen.getByRole("button", { name: "Save Maya Shah" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Please sign in again.");
    expect(screen.getByRole("button", { name: "Save Maya Shah" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Hide Maya Shah" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("article", { name: person.name })).toBeDefined();
    expect(changed).not.toHaveBeenCalled(); expect(dismissed).not.toHaveBeenCalled();
  });

  it("removes a declined card only after server confirmation", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));
    const dismissed = vi.fn();
    render(<PersonCard person={person} presentation="discovery" onDismiss={dismissed} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide Maya Shah" }));
    expect(screen.getByRole("article", { name: person.name })).toBeDefined();
    expect(dismissed).not.toHaveBeenCalled();
    await act(async () => resolveRequest({}));
    expect(screen.queryByRole("article")).toBeNull();
    expect(mocks.request).toHaveBeenCalledWith("/api/matches/match%2Fone/decline", { method: "POST" });
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it("focuses, traps keyboard focus and restores the Connect trigger on dismiss", () => {
    render(<PersonCard person={person} presentation="discovery" />);
    const trigger = screen.getByRole("button", { name: "Connect" });
    trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Connect with Maya Shah" });
    expect(document.activeElement).toBe(within(dialog).getByRole("combobox", { name: "Relationship type" }));
    const submit = within(dialog).getByRole("button", { name: "Send request" });
    submit.focus(); fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(submit);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("submits the contextual request once, prevents busy dismissal and displays confirmed state", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));
    render(<PersonCard person={person} presentation="discovery" />);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    const dialog = screen.getByRole("dialog");
    const reason = within(dialog).getByRole("textbox", { name: /Why would you like to meet/ });
    fireEvent.change(reason, { target: { value: "  I can help with engineering for your learning product.  " } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Optional personal note" }), { target: { value: "  Would you like to compare ideas?  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    fireEvent.submit(reason.closest("form")!);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(within(dialog).getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.request).toHaveBeenCalledWith("/api/matches/match%2Fone/accept", { method: "POST", body: JSON.stringify({ relationshipType: "COLLABORATION", reason: "I can help with engineering for your learning product.", message: "Would you like to compare ideas?" }) });
    await act(async () => resolveRequest({}));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Request sent" }).hasAttribute("disabled")).toBe(true);
  });

  it("preserves a rejected request and permits a corrected retry", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Please add more context.", 422, "VALIDATION_ERROR")).mockResolvedValueOnce({});
    render(<PersonCard person={person} presentation="discovery" />);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    const reason = screen.getByRole("textbox", { name: /Why would you like to meet/ });
    fireEvent.change(reason, { target: { value: "I can help you build the backend." } });
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Please add more context.");
    expect((reason as HTMLTextAreaElement).value).toBe("I can help you build the backend.");
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
});
