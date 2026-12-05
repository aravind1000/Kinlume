// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { AdminDashboard } from "@/components/nexus/admin-dashboard";
import { NexusApiError } from "@/components/nexus/api-client";

const metrics = {
  users: { total: 5, newRegistrations: 1, onboardingCompletionRate: 80, dau: 2, wau: 4, mau: 5 },
  matching: { generated: 8, accepted: 3, acceptanceRate: 37.5, activeConnections: 2 },
  engagement: { messages: 10, opportunities: 2, applications: 1, circles: 1, eventRsvps: 1 },
  referrals: { registered: 1, onboarded: 1, activated: 0, rewarded: 0, activationRate: 0 },
  safety: { openReports: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/admin/metrics") return metrics;
    if (path.startsWith("/api/admin/users")) return { users: [] };
    if (path === "/api/admin/reports") return { reports: [] };
    if (path.startsWith("/api/admin/moderation/reviews")) return { reviews: [] };
    if (path === "/api/admin/appeals") return { appeals: [] };
    if (path === "/api/me") return { user: { id: "admin-1" } };
    if (path === "/api/admin/storage") return { deadLetters: [{
      id: "object-1",
      purpose: "MESSAGE_IMAGE",
      attemptCount: 8,
      lastErrorCode: "STORAGE_REMOVE_FAILED",
      updatedAt: "2026-09-30T08:30:00.000Z",
      objectKey: "must-not-render",
      provider: "must-not-render",
    }] };
    if (path === "/api/admin/storage/object-1/retry" && init?.method === "POST") {
      return { deadLetter: { id: "object-1", purpose: "MESSAGE_IMAGE", attemptCount: 0, lastErrorCode: null, updatedAt: "2026-09-30T08:31:00.000Z" } };
    }
    throw new Error(`Unexpected request: ${path}`);
  });
});

afterEach(cleanup);

it("keeps every admin section available while switching the wrapped navigation", async () => {
  render(<AdminDashboard />);
  await screen.findByRole("tab", { name: "Operations" });
  const tabs = within(screen.getByRole("tablist", { name: "Admin sections" }));
  const labels = ["Overview", "Users", "Reports", "Reviews", "Appeals", "Operations"];
  expect(tabs.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(labels);

  for (const label of labels.slice().reverse()) {
    const tab = tabs.getByRole("tab", { name: label });
    tab.focus();
    expect(document.activeElement).toBe(tab);
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(tabs.getAllByRole("tab", { selected: true })).toHaveLength(1);
    expect(tabs.getAllByRole("tab")).toHaveLength(labels.length);
  }
});

it("shows a redacted dead-letter queue and removes an item only after the retry succeeds", async () => {
  render(<AdminDashboard />);
  fireEvent.click(await screen.findByRole("tab", { name: "Operations" }));

  const queue = await screen.findByRole("region", { name: "Storage cleanup failures" });
  expect(within(queue).getByText("Message image")).toBeTruthy();
  expect(within(queue).getByText("8 attempts")).toBeTruthy();
  expect(document.body.textContent).not.toContain("must-not-render");

  fireEvent.click(within(queue).getByRole("button", { name: "Retry cleanup" }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/admin/storage/object-1/retry", { method: "POST" }));
  expect(await screen.findByText("Cleanup retry queued." )).toBeTruthy();
  expect(within(queue).queryByText("Message image")).toBeNull();
});

it("requests only DEAD_LETTER_RETRY step-up before replaying a protected retry", async () => {
  const base = mocks.request.getMockImplementation();
  let retryAttempts = 0;
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/admin/storage/object-1/retry") {
      retryAttempts += 1;
      if (retryAttempts === 1) throw new NexusApiError("Administrator reauthentication is required", 401, "ADMIN_REAUTHENTICATION_REQUIRED");
      return { deadLetter: { id: "object-1" } };
    }
    if (path === "/api/admin/step-up") return { expiresAt: "2026-09-30T09:00:00.000Z" };
    if (!base) throw new Error("Missing request mock");
    return base(path, init);
  });

  render(<AdminDashboard />);
  fireEvent.click(await screen.findByRole("tab", { name: "Operations" }));
  fireEvent.click(screen.getByRole("button", { name: "Retry cleanup" }));
  fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "admin-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify and continue" }));

  await waitFor(() => expect(retryAttempts).toBe(2));
  const stepUp = mocks.request.mock.calls.find(([path]) => path === "/api/admin/step-up");
  expect(JSON.parse(String(stepUp?.[1]?.body))).toEqual({ password: "admin-password", scopes: ["DEAD_LETTER_RETRY"] });
  expect(await screen.findByText("Cleanup retry queued.")).toBeTruthy();
});
