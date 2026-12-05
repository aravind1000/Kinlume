// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }), useSearchParams: () => new URLSearchParams("q=Learning") }));
import { ProfileExperience, SearchExperience } from "@/components/nexus/account-surfaces";
import { NexusApiError } from "@/components/nexus/api-client";

describe("project discovery and profile presentation", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("renders project titles and descriptions returned by the profile API", async () => {
    mocks.request.mockResolvedValue({ user: { id: "viewer", profile: { firstName: "Ada", lastName: "Lovelace" }, projects: [{ visibility: "PUBLIC", project: { id: "project", title: "Learning tools", description: "Adaptive learning for teachers." } }] } });
    render(<ProfileExperience />);
    expect(await screen.findByText("Learning tools")).toBeDefined();
    expect(screen.getByText("Adaptive learning for teachers.")).toBeDefined();
  });

  it("opens project details without sending the user back through the same search", async () => {
    mocks.request.mockResolvedValue({ people: [{ id: "person/id", name: "Learning mentor", headline: "Teaching together" }], projects: [{ id: "project", title: "Learning tools", description: "A full description of the public project.", status: "IN_PROGRESS" }] });
    render(<SearchExperience />);
    const trigger = await screen.findByRole("button", { name: "View Learning tools" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Learning tools" });
    expect(within(dialog).getByText("A full description of the public project.")).toBeDefined();
    expect(within(dialog).getByText("in progress")).toBeDefined();
    expect(screen.getByRole("link", { name: /Learning mentor/ }).getAttribute("href")).toBe("/profile/person%2Fid");
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("shows the server's plan-limit recovery during global search and retains the query for retry", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Daily searches used.", 429, "PLAN_LIMIT_REACHED"));
    render(<SearchExperience />);
    expect((await screen.findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(screen.getByRole("alert").textContent).toContain("Daily searches used.");
    expect((screen.getByRole("textbox", { name: "Global search" }) as HTMLInputElement).value).toBe("Learning");
    mocks.request.mockResolvedValueOnce({ people: [], projects: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No grounded result for/)).toBeDefined();
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
  });

  it("keeps non-limit search outages generic with a retry and no plan link", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("PLAN_LIMIT_REACHED", 403, "FORBIDDEN"));
    render(<SearchExperience />);
    expect(await screen.findByText("Search could not reach the live Kinlume graph.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
  });
});
