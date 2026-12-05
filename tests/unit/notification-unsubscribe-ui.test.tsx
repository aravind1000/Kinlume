// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));

import { NotificationUnsubscribe } from "@/components/nexus/notification-unsubscribe";

describe("scanner-safe unsubscribe confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/notifications/unsubscribe#token=opaque-token-value");
  });
  afterEach(cleanup);

  it("scrubs the fragment and waits for an explicit user POST", async () => {
    mocks.request.mockResolvedValueOnce({ accepted: true });
    render(<NotificationUnsubscribe />);

    expect(window.location.hash).toBe("");
    const confirm = await screen.findByRole("button", { name: "Confirm unsubscribe" });
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/notifications/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ token: "opaque-token-value" }),
    }));
    expect((await screen.findByText("Preference updated.")).textContent).toBe("Preference updated.");
  });

  it("never sends a request when a scanner opens the tokenless page", async () => {
    window.history.replaceState(null, "", "/notifications/unsubscribe");
    render(<NotificationUnsubscribe />);
    expect((await screen.findByRole("alert")).textContent).toContain("invalid, expired, or was already used");
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
