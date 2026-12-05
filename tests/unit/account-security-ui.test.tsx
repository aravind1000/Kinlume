// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), replace: vi.fn(), refresh: vi.fn(), fetch: vi.fn(), createURL: vi.fn(), revokeURL: vi.fn(), click: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { AccountSecurity } from "@/components/nexus/account-security";
import { NexusApiError } from "@/components/nexus/api-client";

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason: unknown) => void; const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; }); return { promise, resolve, reject }; }
const currentPassword = "CurrentSecret123!";
const newPassword = "DifferentSecret456!";
function fill(label: string, value: string) { fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } }); }
function passwordFields(value = newPassword, confirmation = value) { fill("Current password", currentPassword); fill("New password", value); fill("Confirm new password", confirmation); }
function submitPassword() { fireEvent.submit(screen.getByRole("button", { name: "Change password" }).closest("form")!); }
function openDeletion() { fill("Current password", currentPassword); fill("Type DELETE to confirm", "DELETE"); const trigger = screen.getByRole("button", { name: "Permanently delete account" }); trigger.focus(); fireEvent.click(trigger); return screen.getByRole("dialog", { name: "Delete your account?" }); }
function exportResponse(payload: unknown = { formatVersion: 1, exportedAt: "2026-10-01T10:00:00.000Z", account: { id: "account-owner", profile: { firstName: "Asha" } } }, status = 200, contentType = "application/json") {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": contentType } });
}

describe("compact account security", () => {
  beforeEach(() => {
    vi.resetAllMocks(); vi.stubGlobal("fetch", mocks.fetch);
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: mocks.createURL.mockReturnValue("blob:account-export") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: mocks.revokeURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(mocks.click);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("keeps all real account actions and deletion/subscription warnings without a second page header", () => {
    render(<AccountSecurity />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    for (const name of ["Change password", "Download account data", "Permanently delete account"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Circles, events, opportunities, and Constellations you own and their member contributions/)).toBeDefined();
    expect(screen.getByText(/An active subscription must end before deletion/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Review your plan" }).getAttribute("href")).toBe("/settings?tab=plan#plan");
    expect(mocks.request).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("shows and hides passwords only after an explicit choice", () => {
    render(<AccountSecurity />); passwordFields();
    for (const name of ["Current password", "New password", "Confirm new password"]) expect(screen.getByLabelText(name, { exact: true }).getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show passwords" }));
    expect(screen.getByLabelText("New password", { exact: true }).getAttribute("type")).toBe("text");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show passwords" }));
    expect(screen.getByLabelText("New password", { exact: true }).getAttribute("type")).toBe("password");
  });

  it.each<[string, RegExp]>([
    ["onlylowercase123", /uppercase/],
    ["UPPERCASE123", /lowercase/],
    ["LettersWithoutNumber", /number/],
    [currentPassword, /different/],
  ])("uses the server password validation contract for %s", (password, message) => {
    render(<AccountSecurity />); passwordFields(password); submitPassword();
    expect(screen.getByRole("alert").textContent).toMatch(message); expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects a mistyped new password before requesting a session-revoking change", () => {
    render(<AccountSecurity />); passwordFields(newPassword, "MistypedSecret123!"); submitPassword();
    expect(screen.getByRole("alert").textContent).toContain("do not match"); expect(mocks.request).not.toHaveBeenCalled();
  });

  it("guards same-tick duplicate mutations and redirects only after a confirmed password change", async () => {
    const pending = deferred<unknown>(); const busy = vi.fn(); mocks.request.mockReturnValue(pending.promise);
    render(<AccountSecurity onBusyChange={busy} />); passwordFields();
    const form = screen.getByRole("button", { name: "Change password" }).closest("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); fireEvent.click(screen.getByRole("button", { name: "Download account data" })); });
    expect(mocks.request).toHaveBeenCalledOnce(); expect(mocks.fetch).not.toHaveBeenCalled(); expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.request.mock.calls[0]![0]).toBe("/api/me/password");
    expect(mocks.request.mock.calls[0]![1]).toMatchObject({ method: "POST", body: JSON.stringify({ currentPassword, password: newPassword }) });
    await act(async () => pending.resolve({ changed: true }));
    expect(mocks.replace).toHaveBeenCalledWith("/login?passwordChanged=1"); expect(mocks.refresh).toHaveBeenCalledOnce();
    for (const name of ["Current password", "New password", "Confirm new password"]) expect((screen.getByLabelText(name, { exact: true }) as HTMLInputElement).value).toBe("");
    expect(busy).toHaveBeenCalledWith(true);
  });

  it.each([{}, { changed: false }, { deleted: true }])("does not redirect on an unconfirmed password response %j", async (payload) => {
    mocks.request.mockResolvedValue(payload); render(<AccountSecurity />); passwordFields(); submitPassword();
    expect((await screen.findByRole("alert")).textContent).toContain("did not confirm");
    expect(mocks.replace).not.toHaveBeenCalled(); expect((screen.getByLabelText("New password", { exact: true }) as HTMLInputElement).value).toBe(newPassword);
  });

  it("preserves a failed password draft and permits an explicit retry", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Service unavailable. Please retry.", 503)).mockResolvedValueOnce({ changed: true });
    render(<AccountSecurity />); passwordFields(); submitPassword();
    await screen.findByRole("alert"); expect((screen.getByLabelText("Confirm new password") as HTMLInputElement).value).toBe(newPassword);
    submitPassword(); await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login?passwordChanged=1"));
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404])("clears all sensitive values and visibility on password HTTP %i", async (status) => {
    mocks.request.mockRejectedValue(new NexusApiError("Account access could not be confirmed.", status));
    render(<AccountSecurity />); passwordFields(); fill("Type DELETE to confirm", "DELETE"); fireEvent.click(screen.getByRole("checkbox", { name: "Show passwords" })); submitPassword();
    await screen.findByRole("alert");
    for (const name of ["Current password", "New password", "Confirm new password", "Type DELETE to confirm"]) expect((screen.getByLabelText(name, { exact: true }) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("checkbox", { name: "Show passwords" }) as HTMLInputElement).checked).toBe(false);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("aborts a password change on unmount without navigating from a late confirmation", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    const view = render(<AccountSecurity />); passwordFields(); submitPassword();
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal; view.unmount(); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ changed: true })); expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("requires typed DELETE plus a separate explicit confirmation, with a safe cancel and restored focus", () => {
    render(<AccountSecurity />); const dialog = openDeletion();
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep account" }));
    expect(screen.queryByRole("dialog")).toBeNull(); expect(mocks.request).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Permanently delete account" }));
  });

  it("submits deletion once and waits for the confirmed result before returning home", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    render(<AccountSecurity />); const dialog = openDeletion(); const final = within(dialog).getByRole("button", { name: "Delete account permanently" });
    act(() => { fireEvent.click(final); fireEvent.click(final); });
    expect(mocks.request).toHaveBeenCalledOnce(); expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.request.mock.calls[0]![0]).toBe("/api/me/delete");
    expect(mocks.request.mock.calls[0]![1]).toMatchObject({ method: "DELETE", body: JSON.stringify({ currentPassword, confirmation: "DELETE" }) });
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.getByRole("dialog")).toBeDefined();
    await act(async () => pending.resolve({ deleted: true }));
    expect(mocks.replace).toHaveBeenCalledWith("/"); expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps deletion confirmation open on an active-subscription error without losing the credentials", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Cancel your subscription in Plan settings and wait until it has ended before deleting your account.", 400));
    render(<AccountSecurity />); const dialog = openDeletion(); fireEvent.click(within(dialog).getByRole("button", { name: "Delete account permanently" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("wait until it has ended");
    expect(mocks.replace).not.toHaveBeenCalled(); expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe(currentPassword);
    expect((within(dialog).getByRole("button", { name: "Keep account" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("rejects a malformed deletion result and clears the dialog/credentials if a retry loses access", async () => {
    mocks.request.mockResolvedValueOnce({ deleted: false }).mockRejectedValueOnce(new NexusApiError("Account unavailable", 403));
    render(<AccountSecurity />); const dialog = openDeletion(); fireEvent.click(within(dialog).getByRole("button", { name: "Delete account permanently" }));
    await within(dialog).findByRole("alert"); expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete account permanently" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("alert").textContent).toContain("Account unavailable");
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");
  });

  it("validates an export before starting one private JSON download and cleans up the object URL", async () => {
    mocks.fetch.mockResolvedValue(exportResponse()); const view = render(<AccountSecurity />);
    fill("Current password", currentPassword); fireEvent.click(screen.getByRole("button", { name: "Download account data" }));
    await waitFor(() => expect(mocks.createURL).toHaveBeenCalledOnce());
    expect(mocks.fetch.mock.calls[0]![0]).toBe("/api/me/export");
    expect(mocks.fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", body: JSON.stringify({ currentPassword }) });
    expect((mocks.createURL.mock.calls[0]![0] as Blob).type).toBe("application/json");
    expect(mocks.click).toHaveBeenCalledOnce(); expect(screen.getByRole("status").textContent).toContain("download was started");
    expect(document.querySelector('a[download="kinlume-account.json"]')).toBeNull();
    view.unmount(); expect(mocks.revokeURL).toHaveBeenCalledWith("blob:account-export");
  });

  it.each<[unknown, string]>([
    [{ data: { success: true } }, "application/json"],
    [{ formatVersion: 1, exportedAt: "not-a-date", account: { id: "owner" } }, "application/json"],
    [{ formatVersion: 1, exportedAt: "2026-10-01T00:00:00Z", account: { id: "" } }, "application/json"],
    [{ formatVersion: 1, exportedAt: "2026-10-01T00:00:00Z", account: { id: "owner" } }, "text/html"],
  ])("refuses invalid export payload/format %j", async (payload, type) => {
    mocks.fetch.mockResolvedValue(exportResponse(payload, 200, type)); render(<AccountSecurity />); fill("Current password", currentPassword);
    fireEvent.click(screen.getByRole("button", { name: "Download account data" }));
    expect((await screen.findByRole("alert")).textContent).toContain("valid account export");
    expect(mocks.createURL).not.toHaveBeenCalled(); expect(mocks.click).not.toHaveBeenCalled();
  });

  it("shows the actual export error and clears credentials when access is denied", async () => {
    mocks.fetch.mockResolvedValue(exportResponse({ error: { message: "Your current password is incorrect", code: "UNAUTHORIZED" } }, 401));
    render(<AccountSecurity />); passwordFields(); fill("Type DELETE to confirm", "DELETE");
    fireEvent.click(screen.getByRole("button", { name: "Download account data" }));
    expect((await screen.findByRole("alert")).textContent).toContain("current password is incorrect");
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe(""); expect(mocks.click).not.toHaveBeenCalled();
  });

  it("times out a stalled export and permits a later explicit retry", async () => {
    vi.useFakeTimers();
    mocks.fetch.mockImplementation((_path: string, options: RequestInit) => new Promise((_resolve, reject) => options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })));
    render(<AccountSecurity />); fill("Current password", currentPassword); fireEvent.click(screen.getByRole("button", { name: "Download account data" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole("alert").textContent).toContain("took too long");
    expect((screen.getByRole("button", { name: "Download account data" }) as HTMLButtonElement).disabled).toBe(false);
    expect((mocks.fetch.mock.calls[0]![1] as RequestInit).signal?.aborted).toBe(true); expect(mocks.click).not.toHaveBeenCalled();
  });

  it("guards duplicate exports and never downloads after the panel unmounts", async () => {
    const pending = deferred<Response>(); mocks.fetch.mockReturnValue(pending.promise); const view = render(<AccountSecurity />);
    fill("Current password", currentPassword); const button = screen.getByRole("button", { name: "Download account data" });
    act(() => { fireEvent.click(button); fireEvent.click(button); }); expect(mocks.fetch).toHaveBeenCalledOnce();
    const signal = (mocks.fetch.mock.calls[0]![1] as RequestInit).signal; view.unmount(); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(exportResponse())); expect(mocks.click).not.toHaveBeenCalled(); expect(mocks.createURL).not.toHaveBeenCalled();
  });
});
