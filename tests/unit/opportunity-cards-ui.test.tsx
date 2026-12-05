// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { OpportunityCard } from "@/components/nexus/cards";
import { NexusApiError } from "@/components/nexus/api-client";
import type { OpportunitySummary } from "@/components/nexus/types";

const opportunity: OpportunitySummary = {
  id: "project/one", title: "Design an accessible learning tool", organization: "Learning Circle", type: "PROJECT", location: "Bengaluru", mode: "Remote", match: 80, skills: ["Design", "Accessibility"], deadline: "Closes Oct 30", description: "Help a small team build an accessible learning experience with real educators.", reasons: ["Matches your Design experience"], budget: "INR 20,000–40,000", status: "OPEN",
};

describe("opportunity cards and applications", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("renders actual reasons, budget, skills and a working detail link in full cards", () => {
    render(<OpportunityCard opportunity={opportunity} />);
    expect(screen.getByRole("heading", { level: 3, name: opportunity.title })).toBeDefined();
    expect(screen.getByRole("link", { name: "View details" }).getAttribute("href")).toBe("/opportunities/project%2Fone");
    expect(screen.getByText("80% relevant")).toBeDefined();
    expect(screen.getByText("Matches your Design experience")).toBeDefined();
    expect(screen.getByText("INR 20,000–40,000")).toBeDefined();
    expect(screen.getByLabelText("Relevant skills").textContent).toContain("Accessibility");
  });

  it("keeps compact Home cards compact and never invents missing match reasons", () => {
    const view = render(<OpportunityCard opportunity={opportunity} compact />);
    expect(view.container.querySelector(".opportunity-card.compact")).not.toBeNull();
    expect(screen.queryByText("Why this could fit")).toBeNull();
    expect(screen.queryByText(opportunity.budget!)).toBeNull();
    expect(screen.queryByText(opportunity.description)).toBeNull();
    view.rerender(<OpportunityCard opportunity={{ ...opportunity, reasons: [], budget: undefined, match: 0 }} />);
    expect(screen.queryByText("Why this could fit")).toBeNull();
    expect(screen.queryByText(/% relevant/)).toBeNull();
  });

  it("avoids repeating Remote while preserving a real city alongside the work mode", () => {
    const view = render(<OpportunityCard opportunity={{ ...opportunity, location: "Remote" }} />);
    expect(screen.getAllByText("Remote")).toHaveLength(1);
    view.rerender(<OpportunityCard opportunity={opportunity} />);
    expect(screen.getByText("Bengaluru")).toBeDefined();
    expect(screen.getAllByText("Remote")).toHaveLength(1);
  });

  it("does not offer application or save actions on the viewer's own listing", () => {
    render(<OpportunityCard opportunity={{ ...opportunity, owner: true }} />);
    expect(screen.getByRole("link", { name: "Manage listing" }).getAttribute("href")).toBe("/opportunities/project%2Fone");
    expect(screen.getByText("Your listing")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save opportunity" })).toBeNull();
    expect(screen.queryByText("Why this could fit")).toBeNull();
  });

  it.each([{ expired: true }, { status: "CLOSED" }, { applied: true }])("keeps unavailable and applied actions disabled: %j", (state) => {
    render(<OpportunityCard opportunity={{ ...opportunity, ...state }} />);
    expect(screen.getByRole("button", { name: "applied" in state ? "Applied" : "Applications closed" }).hasAttribute("disabled")).toBe(true);
  });

  it("focuses the application note, traps Tab, and restores focus after Escape", () => {
    render(<OpportunityCard opportunity={opportunity} />);
    const trigger = screen.getByRole("button", { name: "Apply" });
    trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: `Apply to ${opportunity.title}` });
    const message = within(dialog).getByRole("textbox", { name: "Message to Learning Circle · optional" });
    expect(document.activeElement).toBe(message);
    const send = within(dialog).getByRole("button", { name: "Send application" });
    send.focus(); fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(send);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("sends the trimmed note to the existing endpoint and prevents dismissal while submitting", async () => {
    let resolveRequest: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));
    render(<OpportunityCard opportunity={opportunity} />);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const dialog = screen.getByRole("dialog");
    const message = within(dialog).getByRole("textbox");
    fireEvent.change(message, { target: { value: "  I can help with accessibility research.  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send application" }));
    expect(mocks.request).toHaveBeenCalledWith("/api/opportunities/project%2Fone/apply", { method: "POST", body: JSON.stringify({ message: "I can help with accessibility research." }) });
    expect(within(dialog).getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Close" }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    fireEvent.submit(message.closest("form")!);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    await act(async () => { resolveRequest({ application: { id: "real-application" } }); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Applied" }).hasAttribute("disabled")).toBe(true);
  });

  it("preserves a failed application note and allows a successful retry", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("This application needs a more specific note.", 422, "VALIDATION_ERROR")).mockResolvedValueOnce({});
    render(<OpportunityCard opportunity={opportunity} />);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const message = screen.getByRole("textbox");
    fireEvent.change(message, { target: { value: "I have relevant experience." } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This application needs a more specific note.");
    expect((message as HTMLTextAreaElement).value).toBe("I have relevant experience.");
    expect(screen.getByRole("button", { name: "Send application" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("does not falsely change saved state when the save request fails", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Try saving again shortly.", 503, "UNAVAILABLE"));
    const changed = vi.fn();
    render(<OpportunityCard opportunity={opportunity} onSaveChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Try saving again shortly.");
    expect(screen.getByRole("button", { name: "Save opportunity" }).getAttribute("aria-pressed")).toBe("false");
    expect(changed).not.toHaveBeenCalled();
  });
});
