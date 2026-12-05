// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn(), refresh: vi.fn(), search: new URLSearchParams("token=verification-token-value") }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
  useSearchParams: () => mocks.search,
}));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { VerifyEmail } from "@/components/nexus/verify-email";
import { NexusApiError } from "@/components/nexus/api-client";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockReset();
  mocks.search = new URLSearchParams("token=verification-token-value");
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

it.each([
  [{ authenticated: false, user: null }, "/login?verified=true"],
  [{ authenticated: true, user: { legalAcceptanceCurrent: false, emailVerifiedAt: "2026-09-30T00:00:00.000Z", onboardingCompleted: true } }, "/legal-acceptance"],
  [{ authenticated: true, user: { legalAcceptanceCurrent: true, emailVerifiedAt: null, onboardingCompleted: true } }, "/verify-email"],
  [{ authenticated: true, user: { legalAcceptanceCurrent: true, emailVerifiedAt: "2026-09-30T00:00:00.000Z", onboardingCompleted: false } }, "/onboarding"],
  [{ authenticated: true, user: { legalAcceptanceCurrent: true, emailVerifiedAt: "2026-09-30T00:00:00.000Z", onboardingCompleted: true } }, "/home"],
])("routes successful verification using the actual current member state: %j", async (session, destination) => {
  mocks.request.mockImplementation(async (path: string) => {
    if (path === "/api/auth/verify-email") return { verified: true };
    if (path === "/api/auth/session") return session;
    throw new Error(`Unexpected request: ${path}`);
  });
  render(<VerifyEmail />);
  expect(await screen.findByRole("link", { name: "Continue now" })).toHaveAttribute("href", destination);
  expect(mocks.request.mock.calls[0]).toEqual(["/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token: "verification-token-value" }) }]);
});

it("does not consume a one-time verification token twice in React Strict Mode", async () => {
  mocks.request.mockImplementation(async (path: string) => path === "/api/auth/session" ? { authenticated: false, user: null } : { verified: true });
  render(<React.StrictMode><VerifyEmail /></React.StrictMode>);
  await screen.findByRole("link", { name: "Continue now" });
  expect(mocks.request.mock.calls.filter(([path]) => path === "/api/auth/verify-email")).toHaveLength(1);
});

it("requests a fresh email once, describes queued delivery truthfully, and limits accidental resends", async () => {
  vi.useFakeTimers();
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({ accepted: true, developmentToken: "local-only-token" });
  render(<VerifyEmail />);
  const resend = screen.getByRole("button", { name: "Resend verification email" });
  await act(async () => { fireEvent.click(resend); fireEvent.click(resend); });
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("email has been requested");
  expect(screen.getByRole("button", { name: "Resend in 60s" })).toBeDisabled();
  expect(screen.getByRole("link", { name: "Open local development link" })).toHaveAttribute("href", "/verify-email?token=local-only-token");
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByRole("button", { name: "Resend verification email" })).toBeEnabled();
});

it("honors the server retry window instead of repeatedly consuming resend requests", async () => {
  vi.useFakeTimers();
  mocks.search = new URLSearchParams();
  mocks.request.mockRejectedValue(new NexusApiError("Too many requests. Please try again shortly.", 429, "RATE_LIMITED", undefined, undefined, 120_000));
  render(<VerifyEmail />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Resend verification email" })); });
  expect(screen.getByRole("alert")).toHaveTextContent("Too many requests");
  expect(screen.getByRole("button", { name: "Resend in 120s" })).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByRole("button", { name: "Resend in 60s" })).toBeDisabled();
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

it("does not claim success for a malformed resend response", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({ accepted: false });
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("could not send");
  expect(screen.getByRole("button", { name: "Resend verification email" })).toBeEnabled();
});

it("lets a member continue after opening verification in another tab", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({ authenticated: true, user: { legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: false } });
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "I’ve already verified" }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/onboarding"));
  expect(mocks.request).toHaveBeenCalledWith("/api/auth/session");
  expect(mocks.request).not.toHaveBeenCalledWith("/api/auth/resend-verification", expect.anything());
});

it("does not move an unverified member past the verification gate", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({ authenticated: true, user: { legalAcceptanceCurrent: true, emailVerified: false, onboardingCompleted: false } });
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "I’ve already verified" }));
  expect(await screen.findByRole("status")).toHaveTextContent("not verified yet");
  expect(mocks.replace).not.toHaveBeenCalled();
});

it("does not display a verified-login banner when the waiting session expired", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({ authenticated: false, user: null });
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "I’ve already verified" }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  expect(mocks.replace).not.toHaveBeenCalledWith("/login?verified=true");
});

it("requires an actual verification confirmation before showing success", async () => {
  mocks.request.mockResolvedValue({ verified: false });
  render(<VerifyEmail />);
  expect(await screen.findByRole("alert")).toHaveTextContent("could not verify");
  expect(screen.queryByRole("link", { name: "Continue now" })).not.toBeInTheDocument();
  expect(mocks.request).not.toHaveBeenCalledWith("/api/auth/session");
});

it("offers practical sign-in recovery for an expired link opened without its member session", async () => {
  mocks.request.mockRejectedValue(new NexusApiError("This verification link has expired.", 422));
  render(<VerifyEmail canResend={false} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("expired");
  expect(screen.getByRole("link", { name: "Return to login" })).toHaveAttribute("href", "/login");
  expect(screen.queryByRole("button", { name: /resend/i })).not.toBeInTheDocument();
  expect(screen.getByText(/Sign in to the account you want to verify/)).toBeInTheDocument();
});

it("keeps a failed initial email delivery visible and recoverable", async () => {
  mocks.search = new URLSearchParams("delivery=failed");
  render(<VerifyEmail />);
  expect(screen.getByRole("alert")).toHaveTextContent("account was created");
  expect(screen.getByRole("button", { name: "Resend verification email" })).toBeEnabled();
  expect(mocks.request).not.toHaveBeenCalled();
});

it("signs out before switching an unverified member to another account", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockResolvedValue({});
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  expect(mocks.request).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
});

it("does not leave the screen when signout fails and allows retry", async () => {
  mocks.search = new URLSearchParams();
  mocks.request.mockRejectedValue(new NexusApiError("Could not sign out. Try again.", 503));
  render(<VerifyEmail />);
  fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not sign out");
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Use another account" })).toBeEnabled();
});
