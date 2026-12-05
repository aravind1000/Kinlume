// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/components/nexus/account-security", () => ({ AccountSecurity: () => <div>Account exit controls</div> }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));

import { LegalAcceptanceForm } from "@/components/nexus/legal-acceptance-form";

const legalDocuments = {
  terms: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
  privacy: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
};

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockReset(); });
afterEach(cleanup);

it("keeps consent explicit and documents readable without losing the form", () => {
  render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Accept and continue" })).toBeDisabled();
  for (const name of [/Terms of Use/, /Privacy Policy/]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name })).toHaveAttribute("rel", "noreferrer");
  }
  expect(screen.getByText("Account exit controls")).toBeInTheDocument();
});

it("prevents acceptance and signout races while the consent request is pending", async () => {
  let finish: (value: unknown) => void = () => undefined;
  mocks.request.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);
  screen.getAllByRole("checkbox").forEach((checkbox) => fireEvent.click(checkbox));
  const form = screen.getByRole("form", { name: "Accept current legal documents" });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
  screen.getAllByRole("checkbox").forEach((checkbox) => expect(checkbox).toBeDisabled());
  await act(async () => finish({ accepted: true, nextPath: "/onboarding" }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/onboarding"));
});

it("preserves selected consent after failure and allows a deliberate retry", async () => {
  mocks.request.mockRejectedValueOnce(new Error("Please try again.")).mockResolvedValueOnce({ accepted: true, nextPath: "/verify-email" });
  render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);
  screen.getAllByRole("checkbox").forEach((checkbox) => fireEvent.click(checkbox));
  fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Please try again");
  screen.getAllByRole("checkbox").forEach((checkbox) => expect(checkbox).toBeChecked());
  fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/verify-email"));
});
