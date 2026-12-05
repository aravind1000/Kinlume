// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn(), supported: vi.fn(), authenticate: vi.fn(), register: vi.fn(), cancel: vi.fn(), replace: vi.fn(), refresh: vi.fn(), search: new URLSearchParams() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: mocks.supported, startAuthentication: mocks.authenticate, startRegistration: mocks.register, WebAuthnAbortService: { cancelCeremony: mocks.cancel } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }), useSearchParams: () => mocks.search }));
import { PasskeyLogin } from "@/components/nexus/passkey-login";
import { PasskeySettings } from "@/components/nexus/passkey-settings";
import { LoginForm } from "@/components/nexus/auth-forms";
import { authenticationOptions, registrationOptions } from "@/components/nexus/passkeys-data";
import { NexusApiError } from "@/components/nexus/api-client";

const credential = { id: "registered-credential", rawId: "registered-credential", type: "public-key", response: { signature: "signed" }, clientExtensionResults: {} };
const passkey = { id: "saved-key", name: "Personal laptop", createdAt: "2026-10-03T10:00:00.000Z", lastUsedAt: null, deviceType: "singleDevice", backedUp: false };
const authOptions = () => ({ challenge: "abcdefghijklmnopqrstuvxyz", rpId: window.location.hostname, userVerification: "required" });
const regOptions = () => ({ challenge: "abcdefghijklmnopqrstuvxyz", rp: { id: window.location.hostname, name: "Kinlume" }, user: { id: "abcdefghijklmnopqrstuvxyz", name: "member@example.test", displayName: "" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { residentKey: "required", userVerification: "required" } });
const signedIn = { user: { id: "me", legalAcceptanceCurrent: true, emailVerified: true, onboardingCompleted: true } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { resolve, promise }; }
beforeEach(() => {
  vi.clearAllMocks(); mocks.request.mockReset(); mocks.search = new URLSearchParams();
  vi.stubGlobal("isSecureContext", true); mocks.supported.mockReturnValue(true); mocks.authenticate.mockResolvedValue(credential); mocks.register.mockResolvedValue(credential);
  mocks.request.mockImplementation(async (path: string) => {
    if (path === "/api/auth/passkeys/login/options") return { options: authOptions() };
    if (path === "/api/auth/passkeys/login/verify") return signedIn;
    if (path === "/api/auth/passkeys") return { passkeys: [] };
    if (path === "/api/auth/passkeys/register/options") return { options: regOptions() };
    if (path === "/api/auth/passkeys/register/verify") return { passkey };
    if (path === "/api/auth/passkeys/saved-key") return { deleted: true, otherSessionsRevoked: true };
    throw new Error(`Unexpected ${path}`);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("passkey login", () => {
  it("does not invoke biometrics before explicit user action, then verifies before navigation", async () => {
    const success = vi.fn(), busy = vi.fn(); render(<PasskeyLogin disabled={false} onBusyChange={busy} onSuccess={success} />);
    expect(mocks.authenticate).not.toHaveBeenCalled(); expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    await waitFor(() => expect(success).toHaveBeenCalledWith(signedIn));
    expect(mocks.authenticate).toHaveBeenCalledWith({ optionsJSON: authOptions() });
    expect(mocks.request).toHaveBeenCalledWith("/api/auth/passkeys/login/verify", expect.objectContaining({ method: "POST", body: JSON.stringify({ response: credential }) }));
    expect(busy).toHaveBeenCalledWith(true);
  });
  it.each(["unsupported", "insecure"])("keeps password fallback on %s browsers without a request", (mode) => {
    if (mode === "unsupported") mocks.supported.mockReturnValue(false); else vi.stubGlobal("isSecureContext", false);
    render(<PasskeyLogin disabled={false} onBusyChange={vi.fn()} onSuccess={vi.fn()} />); fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    expect(screen.getByRole("alert").textContent).toContain("HTTPS or localhost"); expect(mocks.request).not.toHaveBeenCalled();
  });
  it("handles a cancelled device prompt without navigating or losing password login", async () => {
    mocks.authenticate.mockRejectedValueOnce(new DOMException("Cancelled", "NotAllowedError"));
    const success = vi.fn(), busy = vi.fn(); render(<PasskeyLogin disabled={false} onBusyChange={busy} onSuccess={success} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("cancelled or timed out"); expect(success).not.toHaveBeenCalled(); expect(busy).toHaveBeenLastCalledWith(false);
    expect(mocks.request.mock.calls.some(([path]) => path.endsWith("/verify"))).toBe(false);
  });
  it("ignores late device responses and cancels a ceremony on unmount", async () => {
    const device = deferred<typeof credential>(); mocks.authenticate.mockReturnValueOnce(device.promise);
    const success = vi.fn(); const view = render(<PasskeyLogin disabled={false} onBusyChange={vi.fn()} onSuccess={success} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" })); await waitFor(() => expect(mocks.authenticate).toHaveBeenCalledOnce());
    view.unmount(); await act(async () => device.resolve(credential));
    expect(mocks.cancel).toHaveBeenCalledOnce(); expect(success).not.toHaveBeenCalled(); expect(mocks.request.mock.calls.some(([path]) => path.endsWith("/verify"))).toBe(false);
  });
  it.each([
    [false, true, true, "/legal-acceptance"], [true, false, true, "/verify-email"], [true, true, false, "/onboarding"], [true, true, true, "/opportunities"],
  ])("keeps all account gates for passkey sign-in %j", async (legalAcceptanceCurrent, emailVerified, onboardingCompleted, destination) => {
    mocks.search = new URLSearchParams("next=/opportunities");
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((path, init) => path.endsWith("/login/verify") ? Promise.resolve({ user: { legalAcceptanceCurrent, emailVerified, onboardingCompleted } }) : original(path, init));
    render(<LoginForm />); fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(destination));
  });
  it("locks password and duplicate passkey submissions while waiting", async () => {
    const device = deferred<typeof credential>(); mocks.authenticate.mockReturnValueOnce(device.promise); render(<LoginForm />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    await waitFor(() => expect(mocks.authenticate).toHaveBeenCalledOnce());
    expect((screen.getByLabelText("Password") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Enter Kinlume" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByLabelText("Password").closest("form")!);
    expect(mocks.request.mock.calls.some(([path]) => path === "/api/auth/login")).toBe(false);
  });
  it("rejects malformed server options or a weakened verification policy", () => {
    expect(() => authenticationOptions({ options: { ...authOptions(), rpId: "other.test" } })).toThrow();
    expect(() => authenticationOptions({ options: { ...authOptions(), userVerification: "discouraged" } })).toThrow();
    expect(() => registrationOptions({ options: { ...regOptions(), challenge: "" } })).toThrow();
    expect(registrationOptions({ options: regOptions() }).user.displayName).toBe("");
  });
});

describe("saved passkey settings", () => {
  const props = () => ({ currentPassword: "CurrentPassword123!", disabled: false, onBusyChange: vi.fn(), onPasswordUsed: vi.fn() });
  async function open() { fireEvent.click(screen.getByRole("button", { name: "Manage passkeys" })); await screen.findByText("No passkeys yet. Your password still works."); }
  it("loads on demand and adds a passkey after password check and device proof", async () => {
    const callbacks = props(); render(<PasskeySettings {...callbacks} />); expect(mocks.request).not.toHaveBeenCalled(); await open();
    fireEvent.change(screen.getByLabelText("Passkey name"), { target: { value: "Personal laptop" } }); fireEvent.click(screen.getByRole("button", { name: "Add passkey" }));
    await screen.findByText("Passkey added. You can now choose Sign in with a passkey on the login page.");
    expect(mocks.request).toHaveBeenCalledWith("/api/auth/passkeys/register/options", expect.objectContaining({ body: JSON.stringify({ currentPassword: callbacks.currentPassword }) }));
    expect(mocks.register).toHaveBeenCalledWith({ optionsJSON: regOptions() }); expect(callbacks.onPasswordUsed).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Remove passkey Personal laptop" })).toBeTruthy();
  });
  it("requires a current password and a device label before enrollment", async () => {
    render(<PasskeySettings {...props()} currentPassword="" />); await open();
    fireEvent.change(screen.getByLabelText("Passkey name"), { target: { value: "Laptop" } });
    expect((screen.getByRole("button", { name: "Add passkey" }) as HTMLButtonElement).disabled).toBe(true); expect(mocks.register).not.toHaveBeenCalled();
  });
  it("does not start device enrollment when the password recheck fails", async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((path, init) => path.endsWith("/register/options") ? Promise.reject(new NexusApiError("Your current password is incorrect", 401)) : original(path, init));
    render(<PasskeySettings {...props()} />); await open(); fireEvent.change(screen.getByLabelText("Passkey name"), { target: { value: "Laptop" } }); fireEvent.click(screen.getByRole("button", { name: "Add passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("password is incorrect"); expect(mocks.register).not.toHaveBeenCalled();
  });
  it("requires confirmation, preserves a cancelled key, then removes only after confirmation", async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((path, init) => path === "/api/auth/passkeys" ? Promise.resolve({ passkeys: [passkey] }) : original(path, init));
    const callbacks = props(); render(<PasskeySettings {...callbacks} />); fireEvent.click(screen.getByRole("button", { name: "Manage passkeys" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove passkey Personal laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep passkey" })); expect(mocks.request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove passkey Personal laptop" })); fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove passkey" }));
    await screen.findByText("No passkeys yet. Your password still works."); expect(callbacks.onPasswordUsed).toHaveBeenCalledOnce();
    expect(mocks.request).toHaveBeenCalledWith("/api/auth/passkeys/saved-key", expect.objectContaining({ method: "DELETE", body: JSON.stringify({ currentPassword: callbacks.currentPassword }) }));
  });
  it("does not claim success or remove rows when the server does not confirm deletion", async () => {
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((path, init) => path === "/api/auth/passkeys" ? Promise.resolve({ passkeys: [passkey] }) : path.endsWith("/saved-key") ? Promise.resolve({ deleted: false }) : original(path, init));
    const callbacks = props(); render(<PasskeySettings {...callbacks} />); fireEvent.click(screen.getByRole("button", { name: "Manage passkeys" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove passkey Personal laptop" })); fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not confirm"); expect(callbacks.onPasswordUsed).not.toHaveBeenCalled();
  });
});
