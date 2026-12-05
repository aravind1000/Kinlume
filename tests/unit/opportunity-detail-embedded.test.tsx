// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { OpportunityDetail } from "@/components/nexus/opportunity-detail";

const opportunity = {
  id: "listing-1", type: "PROJECT", title: "Build a useful customer workflow", description: "A real collaboration with clear milestones and useful engineering work.",
  remote: true, location: "Bengaluru", deadline: null, skills: [{ skill: { name: "TypeScript" } }], visibility: "PUBLIC", budgetMin: "500", budgetMax: "1000", currency: "INR", applicationLimit: null,
  owner: false, status: "OPEN", applications: [],
};
const application = { id: "application-1", opportunityId: "listing-1", status: "APPLIED", message: "I can deliver the TypeScript workflow.", appliedAt: "2026-09-30T00:00:00Z" };

describe("embedded opportunity details", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue({ opportunity }); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("uses an inline heading hierarchy without a duplicate page heading or back link", async () => {
    render(<OpportunityDetail opportunityId="listing-1" embedded />);
    await screen.findByRole("heading", { level: 2, name: opportunity.title });
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "About this opportunity" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 3, name: "Apply to this opportunity" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 4, name: "Skills you can bring" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "All opportunities" })).toBeNull();
    const message = screen.getByRole("textbox", { name: "Application message" });
    expect(message.getAttribute("rows")).toBe("4");
    const description = message.getAttribute("aria-describedby");
    expect(description).toBeTruthy();
    expect(document.getElementById(description!)?.textContent).toBe("0 / 2,000 characters");
  });

  it("keeps standalone page headings and navigation unchanged", async () => {
    render(<OpportunityDetail opportunityId="listing-1" />);
    await screen.findByRole("heading", { level: 1, name: opportunity.title });
    expect(screen.getByRole("heading", { level: 2, name: "About this opportunity" })).toBeDefined();
    expect(screen.getByRole("link", { name: "All opportunities" }).getAttribute("href")).toBe("/opportunities");
    expect(screen.getByRole("textbox", { name: "Application message" }).getAttribute("rows")).toBe("6");
  });

  it("notifies the catalog after a successful persisted application and reloads its real status", async () => {
    const onUpdated = vi.fn(); const onApplied = vi.fn();
    let applied = false;
    mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/apply") && init?.method === "POST") { applied = true; return { application }; }
      return { opportunity: { ...opportunity, applications: applied ? [{ id: "application-1", status: "APPLIED", message: "I can deliver the TypeScript workflow.", appliedAt: "2026-09-30T00:00:00Z" }] : [] } };
    });
    render(<OpportunityDetail opportunityId="listing-1" embedded onUpdated={onUpdated} onApplied={onApplied} />);
    const message = await screen.findByRole("textbox", { name: "Application message" });
    fireEvent.change(message, { target: { value: "  I can deliver the TypeScript workflow.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await screen.findByRole("heading", { level: 3, name: "Your application" });
    expect(onUpdated).toHaveBeenCalledOnce();
    expect(onApplied).toHaveBeenCalledWith("listing-1");
    const mutation = mocks.request.mock.calls.find(([path, init]) => path === "/api/opportunities/listing-1/apply" && init?.method === "POST");
    expect(mutation).toBeDefined();
    expect(JSON.parse(mutation![1].body)).toEqual({ message: "I can deliver the TypeScript workflow." });
    expect(screen.getByText("I can deliver the TypeScript workflow.", { exact: true })).toBeDefined();
    expect(screen.getByRole("button", { name: "Withdraw application" })).toBeDefined();
  });

  it("preserves failed drafts, skips catalog notification, and allows an application retry", async () => {
    const onUpdated = vi.fn();
    let failed = true;
    mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/apply") && init?.method === "POST") { if (failed) throw new Error("Offline"); return { application }; }
      return { opportunity };
    });
    render(<OpportunityDetail opportunityId="listing-1" embedded onUpdated={onUpdated} />);
    const message = await screen.findByRole("textbox", { name: "Application message" });
    fireEvent.change(message, { target: { value: "Keep this introduction until it is saved." } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await screen.findByRole("alert");
    expect((message as HTMLTextAreaElement).value).toBe("Keep this introduction until it is saved.");
    expect(onUpdated).not.toHaveBeenCalled();
    failed = false;
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps owner status changes connected to the same authenticated endpoint and catalog refresh", async () => {
    const onUpdated = vi.fn();
    let status = "OPEN";
    mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/applications")) return { applications: [] };
      if (init?.method === "PATCH") status = (JSON.parse(String(init.body)) as { status: string }).status;
      return { opportunity: { ...opportunity, owner: true, status } };
    });
    render(<OpportunityDetail opportunityId="listing-1" embedded onUpdated={onUpdated} />);
    const listingStatus = await screen.findByRole("combobox", { name: "Listing status" });
    fireEvent.change(listingStatus, { target: { value: "CLOSED" } });
    await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
    await waitFor(() => expect((listingStatus as HTMLSelectElement).value).toBe("CLOSED"));
    expect(mocks.request.mock.calls.some(([path, init]) => path === "/api/opportunities/listing-1" && init?.method === "PATCH")).toBe(true);
    expect(screen.getByRole("heading", { level: 3, name: "Applications (0)" })).toBeDefined();
  });

  it("generates unique labelled sections and form descriptions when more than one detail is mounted", async () => {
    const view = render(<><OpportunityDetail opportunityId="listing-1" embedded /><OpportunityDetail opportunityId="listing-2" embedded /></>);
    await waitFor(() => expect(screen.getAllByRole("textbox", { name: "Application message" })).toHaveLength(2));
    const ids = Array.from(view.container.querySelectorAll("[id]")).map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const element of view.container.querySelectorAll("[aria-labelledby], [aria-describedby]")) {
      const references = `${element.getAttribute("aria-labelledby") ?? ""} ${element.getAttribute("aria-describedby") ?? ""}`.trim().split(/\s+/u);
      for (const reference of references) expect(document.getElementById(reference)).not.toBeNull();
    }
  });

  it.each([{}, { application: { ...application, opportunityId: "someone-elses-listing" } }, { application: { ...application, status: "REJECTED" } }, { application: { ...application, appliedAt: "not-a-date" } }])("does not remove a listing or report success for an unconfirmed application", async (payload) => {
    const onApplied = vi.fn(); const onUpdated = vi.fn();
    mocks.request.mockImplementation(async (_path: string, init?: RequestInit) => init?.method === "POST" ? payload : { opportunity });
    render(<OpportunityDetail opportunityId="listing-1" embedded onApplied={onApplied} onUpdated={onUpdated} />);
    const input = await screen.findByRole("textbox", { name: "Application message" });
    fireEvent.change(input, { target: { value: "Keep my introduction." } });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));
    expect((await screen.findByRole("alert")).textContent).toContain("application could not be confirmed");
    expect(onApplied).not.toHaveBeenCalled(); expect(onUpdated).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe("Keep my introduction.");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("prevents duplicate application submissions and ignores a late response after unmount", async () => {
    let resolve: (value: unknown) => void = () => {};
    const onApplied = vi.fn(); const pending = new Promise((done) => { resolve = done; });
    mocks.request.mockImplementation(async (_path: string, init?: RequestInit) => init?.method === "POST" ? pending : { opportunity });
    const view = render(<OpportunityDetail opportunityId="listing-1" embedded onApplied={onApplied} />);
    const input = await screen.findByRole("textbox", { name: "Application message" });
    act(() => { fireEvent.submit(input.closest("form")!); fireEvent.submit(input.closest("form")!); });
    const calls = mocks.request.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(calls).toHaveLength(1);
    const signal = (calls[0]![1] as RequestInit).signal;
    view.unmount(); expect(signal?.aborted).toBe(true);
    await act(async () => resolve({ application }));
    expect(onApplied).not.toHaveBeenCalled();
  });
});
