// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request,
}));

import { AdminStepUpDialog } from "@/components/nexus/admin-step-up-dialog";

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue({ expiresAt: "2026-09-30T12:10:00.000Z" }); });

it("submits a scoped password reauthentication and never renders the password after success", async () => {
  const elevated = vi.fn();
  render(<AdminStepUpDialog scopes={["MODERATION_WRITE"]} onElevated={elevated} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret-password" } });
  fireEvent.click(screen.getByRole("button", { name: /verify and continue/i }));
  await waitFor(() => expect(elevated).toHaveBeenCalledOnce());
  expect(mocks.request).toHaveBeenCalledWith("/api/admin/step-up", {
    method: "POST", body: JSON.stringify({ password: "secret-password", scopes: ["MODERATION_WRITE"] }),
  });
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
});
