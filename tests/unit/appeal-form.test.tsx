// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { AppealForm } from "@/components/nexus/appeal-form";

describe("appeal fragment submission", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    history.replaceState({}, "", `/appeal#token=${"a".repeat(43)}`);
    mocks.request.mockResolvedValue({ receipt: "apr_receipt", status: "OPEN" });
  });

  it("extracts and immediately scrubs the fragment before submitting the opaque token", async () => {
    render(<AppealForm />);
    await waitFor(() => expect(window.location.hash).toBe(""));
    fireEvent.change(screen.getByLabelText(/why should/i), { target: { value: "This action should be independently reviewed." } });
    fireEvent.click(screen.getByRole("button", { name: /submit appeal/i }));
    await screen.findByText(/apr_receipt/i);
    expect(mocks.request).toHaveBeenCalledWith("/api/appeals", {
      method: "POST",
      body: JSON.stringify({ token: "a".repeat(43), reason: "This action should be independently reviewed." }),
    });
    expect(window.location.href).not.toContain("token=");
  });
});
