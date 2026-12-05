// @vitest-environment jsdom
import React from "react";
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
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { NexusApiError } from "@/components/nexus/api-client";
import { SignupForm } from "@/components/nexus/auth-forms";
import { ReferralExperience } from "@/components/nexus/referral-experience";

const PRIVATE_ID = "referral-private-row-id";
const PRIVATE_EMAIL = "private-invite@example.com";
const REFERRAL_URL = "https://nexion.example/signup?ref=ARAVIND-FOUNDERS";

function overview(overrides: Record<string, unknown> = {}) {
  return {
    code: "ARAVIND-FOUNDERS",
    url: REFERRAL_URL,
    count: 7,
    counts: { INVITED: 3, REGISTERED: 1, ONBOARDED: 1, ACTIVE: 1, REWARDED: 1 },
    milestones: { invited: 7, registered: 4, onboarded: 3, activated: 2, rewarded: 1 },
    rewards: [
      { type: "EXTRA_DISCOVERIES", count: 2 },
      { type: "PRO_TRIAL", count: 1 },
      { type: "UNRECOGNIZED_INTERNAL_REWARD", count: 3 },
    ],
    recentActivity: [{
      id: PRIVATE_ID,
      status: "REWARDED",
      rewardType: "EXTRA_DISCOVERIES",
      createdAt: "2026-09-20T10:00:00.000Z",
      registeredAt: "2026-09-21T10:00:00.000Z",
      onboardedAt: "2026-09-22T10:00:00.000Z",
      activatedAt: "2026-09-23T10:00:00.000Z",
      rewardedAt: "2026-09-23T10:00:00.000Z",
      invitedEmailHash: "private-hash-must-never-render",
      recipient: { email: PRIVATE_EMAIL },
    }],
    ...overrides,
  };
}

function installClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

function installShare(share?: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "share", { configurable: true, value: share });
}

function expectText(element: Element | null, text: string) {
  expect(element?.textContent).toContain(text);
}

async function renderReferral(payload = overview()) {
  mocks.request.mockResolvedValueOnce(payload);
  render(<ReferralExperience />);
  await screen.findByRole("heading", { name: "Invite someone unexpected" });
}

function fillSignup() {
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Asha" } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Rao" } });
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "asha@example.com" } });
  fireEvent.change(screen.getByLabelText("Create password"), { target: { value: "StrongReferral123!" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /at least 18/i }));
  fireEvent.click(screen.getByRole("checkbox", { name: /accept the current Terms/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockReset();
  mocks.search = new URLSearchParams();
  installClipboard(vi.fn().mockResolvedValue(undefined));
  installShare(undefined);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(navigator, "share");
});

describe("member referral experience", () => {
  it("rejects malformed overview and recovers through Retry", async () => {
    mocks.request.mockResolvedValueOnce({ ...overview(), milestones: { invited: "seven" } }).mockResolvedValueOnce(overview());
    render(<ReferralExperience />);
    expectText(await screen.findByRole("alert"), "Referral details could not be loaded");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Invite someone unexpected" })).toBeTruthy();
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("shows loading and a compact default invitation view with real totals and section links", async () => {
    let release!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    render(<ReferralExperience />);
    expectText(screen.getByRole("status"), "Loading your referral network");
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    await act(async () => { release(overview()); });
    expect(await screen.findByRole("heading", { name: "Invite someone unexpected" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Referral sections" });
    expect(within(nav).getByRole("link", { name: "Invite people" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Activity" }).getAttribute("href")).toBe("/referrals?tab=activity");
    expect(within(nav).getByRole("link", { name: "Rewards" }).getAttribute("href")).toBe("/referrals?tab=rewards");
    expectText(screen.getByRole("region", { name: "Referral summary" }), "7 invitations");
    expect(screen.getByText(/five extra daily discoveries/i)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Referral activity" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Your referral rewards" })).toBeNull();
    expect(document.body.textContent).not.toContain(PRIVATE_ID);
    expect(document.body.textContent).not.toContain(PRIVATE_EMAIL);
  });

  it("renders cumulative milestones and filters only anonymous recent activity", async () => {
    mocks.search = new URLSearchParams("tab=activity");
    mocks.request.mockResolvedValueOnce(overview());
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Referral activity" });
    const funnel = screen.getByLabelText("Referral progress");
    expectText(within(funnel).getByText("Invitations").nextElementSibling, "7");
    expectText(within(funnel).getByText("Registered").nextElementSibling, "4");
    expectText(within(funnel).getByText("First connection").nextElementSibling, "2");
    expect(screen.getByText("Reward earned")).toBeTruthy();
    expect(screen.getByText(/Dates are shown in UTC/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(PRIVATE_ID);
    expect(document.body.textContent).not.toContain(PRIVATE_EMAIL);
    expect(document.body.textContent).not.toContain("private-hash-must-never-render");
    fireEvent.change(screen.getByLabelText("Activity filter"), { target: { value: "in-progress" } });
    expect(screen.getByRole("heading", { name: "No milestones in this view." })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Activity filter"), { target: { value: "rewarded" } });
    expect(screen.getByText("Reward earned")).toBeTruthy();
  });

  it("renders earned rewards without leaking unknown internal labels or suggesting a redeem action", async () => {
    mocks.search = new URLSearchParams("tab=rewards");
    mocks.request.mockResolvedValueOnce(overview());
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Your referral rewards" });
    const rewards = screen.getByRole("region", { name: "Earned referral rewards" });
    expect(within(rewards).getByText("Extra daily discoveries")).toBeTruthy();
    expect(within(rewards).getByText("2 earned")).toBeTruthy();
    expect(within(rewards).getByText("Kinlume Pro trial")).toBeTruthy();
    expect(within(rewards).getByText("Product reward")).toBeTruthy();
    expect(document.body.textContent).not.toContain("UNRECOGNIZED_INTERNAL_REWARD");
    expect(screen.getByRole("link", { name: "View allowances" }).getAttribute("href")).toBe("/billing?tab=usage");
    expect(screen.queryByRole("button", { name: /redeem/i })).toBeNull();
  });

  it.each(["activity", "rewards"])("renders truthful empty %s state", async (tab) => {
    mocks.search = new URLSearchParams({ tab });
    mocks.request.mockResolvedValueOnce(overview({ count: 0, counts: {}, milestones: { invited: 0, registered: 0, onboarded: 0, activated: 0, rewarded: 0 }, rewards: [], recentActivity: [] }));
    render(<ReferralExperience />);
    if (tab === "activity") {
      expect(await screen.findByRole("heading", { name: "No invitations yet." })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Invite someone" }).getAttribute("href")).toBe("/referrals?tab=invite");
    } else expect(await screen.findByText(/No rewards earned yet/)).toBeTruthy();
  });

  it("falls back to invite tools for unknown tabs", async () => {
    mocks.search = new URLSearchParams("tab=internal");
    await renderReferral();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("copies only the validated URL and reports success after Clipboard resolves", async () => {
    let release!: () => void;
    const writeText = vi.fn().mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
    installClipboard(writeText);
    await renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByRole("button", { name: "Copy link" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    expectText(await screen.findByRole("status"), "Referral link copied");
    expect(writeText).toHaveBeenCalledWith(REFERRAL_URL);
  });

  it("focuses and selects the URL for manual copy when Clipboard fails", async () => {
    installClipboard(vi.fn().mockRejectedValue(new Error("blocked")));
    const select = vi.spyOn(HTMLInputElement.prototype, "select");
    await renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expectText(await screen.findByRole("status"), "Copy the selected link manually");
    expect(document.activeElement).toBe(screen.getByLabelText("Your referral link"));
    expect(select).toHaveBeenCalled();
  });

  it("distinguishes native sharing completion, cancellation, and failure", async () => {
    const share = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new DOMException("cancelled", "AbortError")).mockRejectedValueOnce(new Error("provider secret"));
    installShare(share);
    await renderReferral();
    const button = await screen.findByRole("button", { name: "Share link" });
    fireEvent.click(button);
    expectText(await screen.findByRole("status"), "Sharing completed");
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: REFERRAL_URL }));
    fireEvent.click(button);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(button);
    expectText(await screen.findByRole("alert"), "The referral link could not be shared");
    expect(document.body.textContent).not.toContain("provider secret");
  });

  it("validates email locally and retains input after known validation failure", async () => {
    mocks.request.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (init?.method === "POST") throw new NexusApiError("Invalid email address", 422, "VALIDATION_ERROR");
      return overview();
    });
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    const email = screen.getByLabelText("Email address");
    expect(email.getAttribute("maxlength")).toBe("254");
    fireEvent.change(email, { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expectText(await screen.findByRole("alert"), "Enter a valid email address");
    expect(mocks.request).not.toHaveBeenCalledWith("/api/referrals", expect.objectContaining({ method: "POST" }));
    fireEvent.change(email, { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expectText(await screen.findByRole("alert"), "Invalid email address");
    expect((email as HTMLInputElement).value).toBe("new.member@example.com");
    expect((screen.getByRole("button", { name: "Send invitation" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("normalizes email, validates acceptance, refreshes totals and blocks same-tick duplicates", async () => {
    let resolveInvite!: (value: unknown) => void;
    mocks.request.mockResolvedValueOnce(overview()).mockReturnValueOnce(new Promise((resolve) => { resolveInvite = resolve; }))
      .mockResolvedValueOnce(overview({ count: 8, counts: { INVITED: 4, REGISTERED: 1, ONBOARDED: 1, ACTIVE: 1, REWARDED: 1 }, milestones: { invited: 8, registered: 4, onboarded: 3, activated: 2, rewarded: 1 } }));
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    const email = screen.getByLabelText("Email address");
    fireEvent.change(email, { target: { value: "New.Member@Example.com" } });
    const submit = screen.getByRole("button", { name: "Send invitation" });
    act(() => { fireEvent.submit(submit.closest("form")!); fireEvent.submit(submit.closest("form")!); });
    expect(mocks.request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/referrals", expect.objectContaining({ body: JSON.stringify({ email: "new.member@example.com" }), signal: expect.any(AbortSignal) }));
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolveInvite({ referral: { id: "opaque", status: "INVITED" } }));
    expectText(await screen.findByRole("status"), "Invitation request accepted");
    expectText(screen.getByRole("status"), "Eligible invitations are queued for delivery");
    expect(document.body.textContent).not.toContain("Invitation sent");
    expect((email as HTMLInputElement).value).toBe("");
    await waitFor(() => expectText(screen.getByRole("region", { name: "Referral summary" }), "8 invitations"));
  });

  it("reports refresh failure without claiming delivery or allowing stale invitation tools", async () => {
    mocks.request.mockResolvedValueOnce(overview()).mockResolvedValueOnce({ referral: { id: "opaque", status: "INVITED" } }).mockRejectedValueOnce(new Error("refresh secret"));
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expectText(await screen.findByRole("alert"), "Your invitation request was accepted, but the updated totals are unavailable");
    expectText(screen.getByRole("status"), "Invitation request accepted");
    expect(screen.queryByRole("button", { name: "Send invitation" })).toBeNull();
    expect(document.body.textContent).not.toContain("refresh secret");
  });

  it.each([{}, { referral: { id: "", status: "INVITED" } }, { referral: { id: "opaque", status: "CANCELLED" } }])("requires a valid privacy-safe invite response: %j", async (result) => {
    mocks.request.mockResolvedValueOnce(overview()).mockResolvedValueOnce(result).mockResolvedValueOnce(overview());
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expectText(await screen.findByRole("alert"), "The invitation could not be confirmed");
    expect(screen.queryByText(/Invitation request accepted/)).toBeNull();
    expect((screen.getByRole("button", { name: "Send invitation" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh activity" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Send invitation" }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByLabelText("Email address") as HTMLInputElement).value).toBe("new.member@example.com");
  });

  it.each([new Error("private provider credential"), new NexusApiError("Timed out; refresh before retrying.", 504, "REQUEST_TIMEOUT")])("requires refresh after an ambiguous invitation failure", async (cause) => {
    mocks.request.mockResolvedValueOnce(overview()).mockRejectedValueOnce(cause);
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    await screen.findByRole("alert");
    expect((screen.getByRole("button", { name: "Send invitation" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Refresh activity" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("private provider credential");
  });

  it.each([401, 403, 404])("clears sensitive referral tools after POST access loss %s", async (status) => {
    mocks.request.mockResolvedValueOnce(overview()).mockRejectedValueOnce(new NexusApiError("Access changed", status));
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expectText(await screen.findByRole("alert"), "Your referral access has changed");
    expect(screen.queryByLabelText("Your referral link")).toBeNull();
    expect(screen.queryByLabelText("Email address")).toBeNull();
  });

  it("clears overview after refresh failure rather than offering stale action controls", async () => {
    mocks.request.mockResolvedValueOnce(overview()).mockRejectedValueOnce(new NexusApiError("Sign in again", 401));
    render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh referrals" }));
    expectText(await screen.findByRole("alert"), "Sign in again");
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Referral summary" })).toBeNull();
  });

  it("aborts the read on unmount and ignores its late result", async () => {
    let release!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const view = render(<ReferralExperience />);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => release(overview()));
    expect(screen.queryByRole("heading", { name: "Invite someone unexpected" })).toBeNull();
  });

  it("aborts a pending mutation on unmount and does not issue a follow-up read", async () => {
    let release!: (value: unknown) => void;
    mocks.request.mockResolvedValueOnce(overview()).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const view = render(<ReferralExperience />);
    await screen.findByRole("heading", { name: "Invite someone unexpected" });
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "new.member@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    const signal = mocks.request.mock.calls[1]![1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => release({ referral: { id: "opaque", status: "INVITED" } }));
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
});

describe("signup referral attribution truth", () => {
  it.each([
    ["%20bad%20code%20", "bad code", "Referral code is invalid"],
    ["UNKNOWN-CODE", "UNKNOWN-CODE", "This referral code is unavailable"],
  ])("preserves %s for server validation, keeps fields after rejection, and offers plain signup", async (queryValue, expectedCode, serverMessage) => {
    mocks.search = new URLSearchParams(`ref=${queryValue}`);
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/api/registration/status") return {
        mode: "open",
        registrationAvailable: true,
        invitationRequired: false,
        legalDocuments: {
          terms: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
          privacy: { version: "2026-09-29", effectiveAt: "2026-09-29T00:00:00.000Z" },
        },
      };
      throw new NexusApiError(serverMessage, 422, "VALIDATION_ERROR");
    });
    render(<SignupForm />);

    expect(screen.getByText(/Referral code will be checked when you create your account/)).toBeTruthy();
    expect(screen.queryByText("Referral applied.")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue without a referral" })).toBeTruthy();
    await screen.findByRole("button", { name: "Start discovering" });
    fillSignup();
    fireEvent.click(screen.getByRole("button", { name: "Start discovering" }));

    expectText(await screen.findByRole("alert"), serverMessage);
    expect((screen.getByLabelText("First name") as HTMLInputElement).value).toBe("Asha");
    expect((screen.getByLabelText("Email address") as HTMLInputElement).value).toBe("asha@example.com");
    expect((screen.getByRole("button", { name: "Start discovering" }) as HTMLButtonElement).disabled).toBe(false);
    expect(mocks.request).toHaveBeenCalledWith("/api/auth/register", expect.objectContaining({
      method: "POST",
      body: expect.stringContaining(`\"referralCode\":\"${expectedCode}\"`),
    }));
  });
});
