// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
  useSearchParams: () => mocks.search,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { NexusApiError } from "@/components/nexus/api-client";
import { LoginForm, SignupForm } from "@/components/nexus/auth-forms";
import { LegalAcceptanceForm } from "@/components/nexus/legal-acceptance-form";

const legalDocuments = {
  terms: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
  privacy: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
} as const;

function registrationStatus(overrides: Record<string, unknown> = {}) {
  return {
    mode: "invitation-only",
    registrationAvailable: true,
    invitationRequired: true,
    legalDocuments,
    ...overrides,
  };
}

function fillIdentity() {
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Asha" } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Rao" } });
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "Asha@Example.com" } });
  fireEvent.change(screen.getByLabelText("Create password"), { target: { value: "StrongLaunch123!" } });
}

function acceptEligibility() {
  fireEvent.click(screen.getByRole("checkbox", { name: /I confirm that I am at least 18/i }));
  fireEvent.click(screen.getByRole("checkbox", { name: /I accept the current Terms of Use/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockReset();
  mocks.search = new URLSearchParams();
  window.history.replaceState({}, "", "/signup");
});

afterEach(cleanup);

describe("login eligibility routing", () => {
  it("shows accessible login field errors without consuming a sign-in attempt", () => {
    render(<LoginForm />);
    fireEvent.click(screen.getByRole("button", { name: "Enter Kinlume" }));

    expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription("Enter a valid email address.");
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription("Enter your password.");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("does not apply new-password complexity rules to an existing password", async () => {
    mocks.request.mockResolvedValueOnce({ user: { legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true } });
    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "member@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "old-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter Kinlume" }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/home"));
    expect(screen.getByLabelText("Password")).toHaveAttribute("minlength", "1");
  });

  it("maps authoritative login validation errors and clears a corrected field", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Request validation failed", 422, "VALIDATION_ERROR", { fieldErrors: { email: ["This email address is invalid."] } }));
    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "member@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongLaunch123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter Kinlume" }));
    expect(await screen.findByText("This email address is invalid.", { exact: true })).toBeVisible();
    expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription("This email address is invalid.");
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "fixed@example.com" } });
    expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "false");
  });

  it("confirms a completed password reset on the login screen", () => {
    mocks.search = new URLSearchParams("reset=true");
    render(<LoginForm />);
    expect(screen.getByRole("status")).toHaveTextContent("Password updated. Log in with your new password.");
  });

  it("routes stale legal acceptance ahead of verification, onboarding, and requested destinations", async () => {
    mocks.search = new URLSearchParams("next=/opportunities");
    mocks.request.mockResolvedValueOnce({
      user: {
        legalAcceptanceCurrent: false,
        emailVerified: false,
        onboardingCompleted: false,
      },
    });

    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "Member@Example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongLaunch123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter Kinlume" }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/legal-acceptance"));
    expect(mocks.replace).not.toHaveBeenCalledWith("/verify-email");
    expect(mocks.replace).not.toHaveBeenCalledWith("/opportunities");
  });

  it("rejects backslash and encoded-separator network paths from the post-login destination", async () => {
    mocks.search = new URLSearchParams("next=/%255Cevil.example");
    mocks.request.mockResolvedValueOnce({
      user: { legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true },
    });

    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "member@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "StrongLaunch123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter Kinlume" }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/home"));
    expect(mocks.replace).not.toHaveBeenCalledWith(expect.stringContaining("evil.example"));
  });
});

describe("launch registration UI", () => {
  it("shows authoritative signup field errors without losing entered details or consent", async () => {
    mocks.request.mockResolvedValueOnce(registrationStatus());
    mocks.request.mockRejectedValueOnce(new NexusApiError("Request validation failed", 422, "VALIDATION_ERROR", { fieldErrors: { password: ["Choose a different password."] } }));
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });
    fillIdentity();
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));

    expect(await screen.findByText("Choose a different password.", { exact: true })).toBeVisible();
    expect(screen.getByLabelText("Create password")).toHaveAccessibleDescription("Choose a different password.");
    expect(screen.getByLabelText("Email address")).toHaveValue("Asha@Example.com");
    expect(screen.getByRole("checkbox", { name: /I accept the current Terms/i })).toBeChecked();
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeEnabled();
  });

  it("identifies invalid referral input rather than showing an unexplained validation error", async () => {
    mocks.request.mockResolvedValueOnce(registrationStatus());
    mocks.request.mockRejectedValueOnce(new NexusApiError("Request validation failed", 422, "VALIDATION_ERROR", { fieldErrors: { referralCode: ["Use 32 characters or fewer."] } }));
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });
    fillIdentity();
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Referral code: Use 32 characters or fewer.");
  });

  it("shows actionable identity errors before sending registration", async () => {
    mocks.request.mockResolvedValueOnce(registrationStatus());
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));

    expect(await screen.findByText("Enter your first name.", { exact: true })).toBeVisible();
    expect(screen.getByText("Enter your last name.", { exact: true })).toBeVisible();
    expect(screen.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
    expect(screen.getByText("Use at least 10 characters with uppercase, lowercase, and a number.", { exact: true })).toBeVisible();
    expect(screen.getByLabelText("First name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("First name")).toHaveAccessibleDescription("Enter your first name.");
    expect(screen.getByLabelText("Last name")).toHaveAccessibleDescription("Enter your last name.");
    expect(screen.getByLabelText("Email address")).toHaveAccessibleDescription("Enter a valid email address.");
    expect(screen.getByLabelText("First name")).toHaveFocus();
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("explains required password rules before typing and keeps symbols optional", async () => {
    mocks.request.mockResolvedValueOnce(registrationStatus());
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });
    const password = screen.getByLabelText("Create password");
    expect(password).toHaveAccessibleDescription(/10–128 characters.*Uppercase & lowercase.*At least one number/);
    fireEvent.change(password, { target: { value: "Short1!" } });
    expect(screen.getByText("Meet all three requirements to continue.")).toBeVisible();
    fireEvent.change(password, { target: { value: "StrongLaunch123" } });
    expect(screen.getByText("Requirements met. A symbol adds variety.")).toBeVisible();
    expect(screen.getByRole("list", { name: "Password requirements" }).querySelectorAll('[data-met="true"]')).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide password" })).toHaveAttribute("aria-pressed", "true");
  });

  it("locks entered details and sends only one request while account creation is pending", async () => {
    let rejectRegistration!: (reason: unknown) => void;
    mocks.request.mockResolvedValueOnce(registrationStatus());
    mocks.request.mockReturnValueOnce(new Promise((_, reject) => { rejectRegistration = reject; }));
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });
    fillIdentity();
    acceptEligibility();
    const form = screen.getByRole("form", { name: "Create your Kinlume account" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("First name")).toBeDisabled();
    expect(screen.getByLabelText("Create password")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /at least 18/i })).toBeDisabled();
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/auth/register")).toHaveLength(1);
    await act(async () => rejectRegistration(new NexusApiError("Try again shortly.", 503, "SERVICE_UNAVAILABLE")));
    expect(form).toHaveAttribute("aria-busy", "false");
    expect(screen.getByLabelText("First name")).toBeEnabled();
    expect(screen.getByLabelText("First name")).toHaveValue("Asha");
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("fails closed while status is loading and keeps invitation-only signup unavailable without a code", async () => {
    let releaseStatus!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { releaseStatus = resolve; }));
    render(<SignupForm />);

    expect(screen.getByRole("button", { name: "Checking availability…" })).toBeDisabled();
    await act(async () => { releaseStatus(registrationStatus()); });
    expect(await screen.findByRole("alert")).toHaveTextContent("A launch invitation is required");
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeDisabled();
    expect(mocks.request).toHaveBeenCalledWith("/api/registration/status", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("captures and scrubs the invitation, preserves referral attribution, and sends exact independent evidence", async () => {
    const invitationCode = "I".repeat(43);
    mocks.search = new URLSearchParams("ref=BUILDER-1");
    window.history.replaceState({}, "", "/signup?ref=BUILDER-1");
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/registration/status") return registrationStatus();
      if (path === "/api/auth/register") return { verificationEmailSent: true };
      throw new Error(`Unexpected request: ${path}`);
    });

    render(<SignupForm hasCapturedInvitation />);
    await screen.findByText(/invitation will be checked securely/i);
    expect(window.location.search).toBe("?ref=BUILDER-1");
    expect(document.body.textContent).not.toContain(invitationCode);
    expect(screen.queryByText(/invitation (is )?valid/i)).toBeNull();

    fillIdentity();
    const submit = screen.getByRole("button", { name: "Start discovering" });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I accept the current Terms/i }));
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I confirm that I am at least 18/i }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/verify-email"));
    const registerCall = mocks.request.mock.calls.find(([path]) => path === "/api/auth/register");
    expect(registerCall).toBeTruthy();
    expect(JSON.parse(String(registerCall?.[1]?.body))).toEqual({
      firstName: "Asha",
      lastName: "Rao",
      email: "asha@example.com",
      password: "StrongLaunch123!",
      adultConfirmed: true,
      termsVersion: legalDocuments.terms.version,
      privacyVersion: legalDocuments.privacy.version,
      referralCode: "BUILDER-1",
    });
  });

  it("can remove referral attribution without discarding the captured launch invitation", async () => {
    mocks.search = new URLSearchParams("ref=OPTIONAL-REF");
    window.history.replaceState({}, "", "/signup?ref=OPTIONAL-REF");
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/registration/status") return registrationStatus();
      if (path === "/api/auth/register") return { verificationEmailSent: true };
      throw new Error(`Unexpected request: ${path}`);
    });
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByRole("button", { name: "Start discovering" });

    fireEvent.click(screen.getByRole("button", { name: "Continue without a referral" }));
    expect(window.location.search).toBe("");
    fillIdentity();
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/verify-email"));
    const registerCall = mocks.request.mock.calls.find(([path]) => path === "/api/auth/register");
    const body = JSON.parse(String(registerCall?.[1]?.body));
    expect(body).not.toHaveProperty("invitationCode");
    expect(body).not.toHaveProperty("referralCode");
  });

  it("surfaces closed or malformed status without enabling account creation", async () => {
    mocks.request.mockResolvedValueOnce(registrationStatus({ mode: "closed", registrationAvailable: false, invitationRequired: false }));
    const view = render(<SignupForm />);
    expect(await screen.findByRole("alert")).toHaveTextContent("New registrations are not available");
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeDisabled();
    view.unmount();

    mocks.request.mockResolvedValueOnce({ mode: "open", registrationAvailable: true, legalDocuments: {} });
    render(<SignupForm />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Registration availability could not be verified");
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeDisabled();
  });

  it.each([
    { mode: "closed", registrationAvailable: true, invitationRequired: false },
    { mode: "invitation-only", registrationAvailable: true, invitationRequired: false },
    { mode: "open", registrationAvailable: true, invitationRequired: true },
  ])("fails closed on contradictory authoritative status: %j", async (contradiction) => {
    mocks.request.mockResolvedValueOnce(registrationStatus(contradiction));
    render(<SignupForm hasCapturedInvitation />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Registration availability could not be verified");
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeDisabled();
  });

  it("keeps identity and consent choices after authoritative invitation rejection", async () => {
    mocks.search = new URLSearchParams();
    window.history.replaceState({}, "", "/signup");
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/registration/status") return registrationStatus();
      throw new NexusApiError("This invitation cannot be used.", 422, "INVITATION_UNAVAILABLE");
    });
    render(<SignupForm hasCapturedInvitation />);
    await screen.findByText(/invitation will be checked securely/i);
    fillIdentity();
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This invitation cannot be used.");
    expect(screen.getByLabelText("First name")).toHaveValue("Asha");
    expect(screen.getByRole("checkbox", { name: /at least 18/i })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /I accept the current Terms/i })).toBeChecked();
    expect(screen.getByRole("button", { name: "Start discovering" })).toBeEnabled();
  });
});

describe("legacy legal acceptance UI", () => {
  it("requires separate adult and policy confirmation, posts exact versions, and follows only a safe next path", async () => {
    mocks.request.mockResolvedValueOnce({ accepted: true, nextPath: "/onboarding" });
    render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);

    const form = screen.getByRole("form", { name: "Accept current legal documents" });
    expect(within(form).getAllByText("Version 2026-09-29", { selector: "span" })).toHaveLength(2);
    const submit = within(form).getByRole("button", { name: "Accept and continue" });
    expect(submit).toBeDisabled();
    fireEvent.click(within(form).getByRole("checkbox", { name: /at least 18/i }));
    expect(submit).toBeDisabled();
    fireEvent.click(within(form).getByRole("checkbox", { name: /I accept the current Terms/i }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/onboarding"));
    expect(mocks.request).toHaveBeenCalledWith("/api/legal/accept", {
      method: "POST",
      body: JSON.stringify({ adultConfirmed: true, termsVersion: "2026-09-29", privacyVersion: "2026-09-29" }),
    });
  });

  it("rejects malformed success data and keeps non-paywalled account-exit controls available", async () => {
    mocks.request.mockResolvedValueOnce({ accepted: true, nextPath: "https://attacker.example" });
    render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.getByText("Download your data")).toBeTruthy();
    expect(screen.getByText("Delete account")).toBeTruthy();
    acceptEligibility();
    fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("unexpected response");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("signs out without requiring legal acceptance", async () => {
    mocks.request.mockResolvedValueOnce({});
    render(<LegalAcceptanceForm legalDocuments={legalDocuments} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
    expect(mocks.request).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
  });
});
