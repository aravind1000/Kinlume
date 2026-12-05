// @vitest-environment jsdom
import React from "react";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { OpportunityListItem } from "@/components/nexus/opportunity-list-item";
import { NexusApiError } from "@/components/nexus/api-client";
import type { OpportunitySummary } from "@/components/nexus/types";

const opportunity: OpportunitySummary = {
  id: "project/one", title: "Product designer", organization: "Learning Circle", type: "PROJECT", location: "Bengaluru", mode: "Remote", match: 80, skills: ["Design", "Accessibility"], deadline: "Closes Oct 30", description: "Build an accessible learning experience with real educators.", reasons: ["Matches your Design experience", "Second reason should stay in details"], budget: "INR 20,000–40,000", status: "OPEN",
};

function setDesktop(matches: boolean) {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches, media: "(min-width: 960px)", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() })));
}

describe("compact opportunity rows", () => {
  beforeEach(() => { vi.resetAllMocks(); setDesktop(true); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows concise real metadata and only one match hint without large-card content", () => {
    const view = render(<OpportunityListItem opportunity={opportunity} selected onSelect={vi.fn()} />);
    expect(view.container.querySelector("article.opportunity-card")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: opportunity.title })).toBeDefined();
    expect(screen.getByRole("link", { name: opportunity.title }).getAttribute("href")).toBe("/opportunities/project%2Fone");
    expect(screen.getByText("Learning Circle")).toBeDefined();
    expect(screen.getByText("Bengaluru · Remote")).toBeDefined();
    expect(screen.getByText(opportunity.budget!)).toBeDefined();
    expect(screen.getByText("Matches your Design experience")).toBeDefined();
    expect(screen.queryByText("Second reason should stay in details")).toBeNull();
    expect(screen.queryByText(opportunity.description)).toBeNull();
    expect(screen.queryByText("Accessibility")).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.queryByText("Why this could fit")).toBeNull();
  });

  it("selects the desktop detail pane for standard and keyboard-activated clicks", () => {
    const select = vi.fn();
    render(<OpportunityListItem opportunity={opportunity} selected onSelect={select} />);
    const link = screen.getByRole("link", { name: opportunity.title });
    expect(link.getAttribute("aria-current")).toBe("true");
    const mouse = createEvent.click(link, { button: 0, detail: 1 });
    fireEvent(link, mouse);
    const keyboard = createEvent.click(link, { button: 0, detail: 0 });
    fireEvent(link, keyboard);
    expect(mouse.defaultPrevented).toBe(true);
    expect(keyboard.defaultPrevented).toBe(true);
    expect(select).toHaveBeenCalledTimes(2);
    expect(select).toHaveBeenLastCalledWith("project/one");
  });

  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])("keeps native modified/new-tab navigation: %j", (modifiers) => {
    const select = vi.fn();
    render(<OpportunityListItem opportunity={opportunity} selected={false} onSelect={select} />);
    const link = screen.getByRole("link", { name: opportunity.title });
    const event = createEvent.click(link, { button: 0, ...modifiers });
    // Prevent jsdom's navigation timer without changing the event seen by React.
    document.addEventListener("click", (bubbled) => bubbled.preventDefault(), { once: true });
    fireEvent(link, event);
    expect(select).not.toHaveBeenCalled();
  });

  it("keeps mobile navigation native and does not expose a desktop selection state", () => {
    setDesktop(false);
    const select = vi.fn();
    render(<OpportunityListItem opportunity={opportunity} selected onSelect={select} />);
    const link = screen.getByRole("link", { name: opportunity.title });
    expect(link.hasAttribute("aria-current")).toBe(false);
    document.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(select).not.toHaveBeenCalled();
  });

  it("deduplicates Remote and never invents a missing match", () => {
    render(<OpportunityListItem opportunity={{ ...opportunity, location: "Remote", reasons: undefined, match: 0, budget: undefined }} selected={false} onSelect={vi.fn()} />);
    expect(screen.getAllByText("Remote")).toHaveLength(1);
    expect(screen.getByText("Project")).toBeDefined();
    expect(screen.queryByText(/relevant to your profile/)).toBeNull();
    expect(screen.queryByText(/INR/)).toBeNull();
  });

  it.each([{ owner: true, text: "Your listing" }, { applied: true, text: "Applied" }, { status: "CLOSED", text: "Applications closed" }, { expired: true, text: "Applications closed" }])("renders honest status without match promotion: $text", ({ text, ...state }) => {
    render(<OpportunityListItem opportunity={{ ...opportunity, ...state }} selected={false} onSelect={vi.fn()} />);
    expect(screen.getByText(text)).toBeDefined();
    expect(screen.queryByText("Matches your Design experience")).toBeNull();
    if ("owner" in state) expect(screen.queryByRole("button", { name: "Save opportunity" })).toBeNull();
  });

  it("saves and unsaves through the actual endpoint while preventing duplicate requests", async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({});
    const changed = vi.fn();
    render(<OpportunityListItem opportunity={opportunity} selected={false} onSelect={vi.fn()} onSavedChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    expect(screen.getByRole("button", { name: "Updating saved opportunity" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Updating saved opportunity" }));
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/opportunities/project%2Fone/save", { method: "POST" });
    await act(async () => { finish({}); });
    expect(changed).toHaveBeenLastCalledWith("project/one", true);
    expect(screen.getByRole("button", { name: "Unsave opportunity" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Unsave opportunity" }));
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith("project/one", false));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/opportunities/project%2Fone/save", { method: "DELETE" });
  });

  it("retains the actual saved state after errors and permits retry", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Try saving again shortly.", 503, "UNAVAILABLE")).mockResolvedValueOnce({});
    const changed = vi.fn();
    render(<OpportunityListItem opportunity={opportunity} selected={false} onSelect={vi.fn()} onSavedChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Try saving again shortly.");
    expect(screen.getByRole("button", { name: "Save opportunity" }).getAttribute("aria-pressed")).toBe("false");
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith("project/one", true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("synchronizes a changed saved prop from the detail panel, including reverting it", () => {
    const props = { opportunity, selected: false, onSelect: vi.fn() };
    const view = render(<OpportunityListItem {...props} />);
    expect(screen.getByRole("button", { name: "Save opportunity" }).getAttribute("aria-pressed")).toBe("false");
    view.rerender(<OpportunityListItem {...props} opportunity={{ ...opportunity, saved: true }} />);
    expect(screen.getByRole("button", { name: "Unsave opportunity" }).getAttribute("aria-pressed")).toBe("true");
    view.rerender(<OpportunityListItem {...props} opportunity={{ ...opportunity, saved: false }} />);
    expect(screen.getByRole("button", { name: "Save opportunity" }).getAttribute("aria-pressed")).toBe("false");
  });
});
