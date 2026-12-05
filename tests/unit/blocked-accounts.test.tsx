// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { BlockedAccounts } from "@/components/nexus/blocked-accounts";
import { NexusApiError } from "@/components/nexus/api-client";

const account = { id: "block-one", displayName: "Meera Sen", createdAt: "2026-10-02T06:00:00.000Z" };
const fixture = { blocks: [account], nextCursor: null };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
async function openConfirmation() {
  const trigger = await screen.findByRole("button", { name: "Unblock Meera Sen" });
  trigger.focus(); fireEvent.click(trigger);
  return screen.getByRole("dialog", { name: "Unblock Meera Sen?" });
}

describe("blocked accounts settings", () => {
  beforeEach(() => { vi.resetAllMocks(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("loads the authenticated list and only renders the safe identity", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    render(<BlockedAccounts />);
    expect(screen.getByRole("status").textContent).toBe("Loading blocked accounts…");
    expect(screen.queryByRole("button", { name: "Unblock Meera Sen" })).toBeNull();
    await act(async () => pending.resolve(fixture));
    expect(screen.getByText("Meera Sen")).toBeDefined();
    expect(screen.queryByRole("link")).toBeNull();
    expect(mocks.request).toHaveBeenCalledWith("/api/blocks?limit=20", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it("shows a helpful verified empty state", async () => {
    mocks.request.mockResolvedValue({ blocks: [], nextCursor: null }); render(<BlockedAccounts />);
    await screen.findByRole("heading", { name: "No blocked accounts" });
    expect(screen.getByText(/Accounts you block from a profile/)).toBeDefined();
  });

  it.each([
    {}, { blocks: [], nextCursor: undefined }, { blocks: [{ ...account, id: "" }], nextCursor: null },
    { blocks: [{ ...account, createdAt: "invalid" }], nextCursor: null },
    { blocks: [account, account], nextCursor: null },
  ])("does not present malformed data as a verified list: %j", async (response) => {
    mocks.request.mockResolvedValueOnce(response).mockResolvedValueOnce(fixture);
    render(<BlockedAccounts />);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be verified");
    expect(screen.queryByRole("heading", { name: "No blocked accounts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading blocked accounts" }));
    await screen.findByText("Meera Sen");
  });

  it("keeps the block when confirmation is cancelled and returns keyboard focus", async () => {
    mocks.request.mockResolvedValue(fixture); render(<BlockedAccounts />);
    const dialog = await openConfirmation();
    expect(dialog.textContent).toContain("Previous connections and ended chats will not be restored");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep blocked" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unblock Meera Sen" }));
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("submits only the block identifier once and waits for a verified receipt", async () => {
    const pending = deferred<unknown>(); const busy = vi.fn();
    mocks.request.mockResolvedValueOnce(fixture).mockReturnValueOnce(pending.promise);
    render(<BlockedAccounts onBusyChange={busy} />);
    const dialog = await openConfirmation();
    const button = within(dialog).getByRole("button", { name: "Unblock" });
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ blockId: "block-one" });
    expect(mocks.request.mock.calls[1]![1].method).toBe("DELETE");
    expect((within(dialog).getByRole("button", { name: "Keep blocked" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryByText("Meera Sen has been unblocked.")).toBeNull();
    await act(async () => pending.resolve({ unblocked: true, blockId: account.id }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Meera Sen has been unblocked.");
    expect(screen.getByRole("heading", { name: "No blocked accounts" })).toBeDefined();
    expect(busy.mock.calls).toEqual([[true], [false]]);
  });

  it.each([{ unblocked: false, blockId: account.id }, { unblocked: true, blockId: "another-block" }, { unblocked: true }])("rejects an unverified mutation receipt and requires refreshing: %j", async (receipt) => {
    mocks.request.mockResolvedValueOnce(fixture).mockResolvedValueOnce(receipt).mockResolvedValueOnce(fixture);
    render(<BlockedAccounts />);
    const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be verified");
    expect((within(dialog).getByRole("button", { name: "Unblock" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close and verify" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Blocked accounts" })));
    expect(screen.getByText("Meera Sen")).toBeDefined();
    expect((screen.getByRole("button", { name: "Unblock Meera Sen" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Refresh blocked accounts" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Unblock Meera Sen" }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("retains the block and reports a definitive rate limit rejection", async () => {
    mocks.request.mockResolvedValueOnce(fixture).mockRejectedValueOnce(new NexusApiError("Please wait before trying again.", 429));
    render(<BlockedAccounts />); const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Please wait before trying again.");
    expect(screen.getByText("Meera Sen")).toBeDefined();
    expect(screen.queryByText("Meera Sen has been unblocked.")).toBeNull();
  });

  it("treats timeouts as uncertain, rather than falsely reporting an unblock", async () => {
    mocks.request.mockResolvedValueOnce(fixture).mockRejectedValueOnce(new NexusApiError("Timed out", 504));
    render(<BlockedAccounts />); const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    await screen.findByRole("alert");
    expect((within(dialog).getByRole("button", { name: "Unblock" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Meera Sen has been unblocked.")).toBeNull();
  });

  it("clears stale account data when the session expires during a mutation", async () => {
    mocks.request.mockResolvedValueOnce(fixture).mockRejectedValueOnce(new NexusApiError("Sign in", 401));
    render(<BlockedAccounts />); const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    expect((await screen.findByRole("alert")).textContent).toContain("sign in again");
    expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByText("Meera Sen")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region", { name: "Blocked accounts" })));
  });

  it("paginates with opaque cursors and reloads the first page on refresh", async () => {
    const other = { ...account, id: "block-two", displayName: "Blocked account" };
    mocks.request.mockResolvedValueOnce({ blocks: [account], nextCursor: "signed/cursor+value" }).mockResolvedValueOnce({ blocks: [other], nextCursor: null }).mockResolvedValueOnce(fixture);
    render(<BlockedAccounts />); await screen.findByText("Meera Sen");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Blocked account");
    expect(mocks.request.mock.calls[1]![0]).toBe("/api/blocks?limit=20&cursor=signed%2Fcursor%2Bvalue");
    expect(screen.queryByText("Meera Sen")).toBeNull();
    expect(screen.getByText("Page 2")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("Meera Sen");
    expect(mocks.request.mock.calls[2]![0]).toBe("/api/blocks?limit=20");
  });

  it("prevents mutations while another settings action is pending", async () => {
    mocks.request.mockResolvedValue(fixture); render(<BlockedAccounts disabled />);
    expect((await screen.findByRole("button", { name: "Unblock Meera Sen" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("aborts a pending list read on unmount", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    const view = render(<BlockedAccounts />);
    const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal;
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(fixture));
    expect(screen.queryByText("Meera Sen")).toBeNull();
  });

  it("rechecks the server after navigating away from an in-flight mutation", async () => {
    const pending = deferred<unknown>(); const busy = vi.fn();
    mocks.request.mockResolvedValueOnce(fixture).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ blocks: [], nextCursor: null });
    const view = render(<BlockedAccounts onBusyChange={busy} />);
    const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unblock" }));
    const signal = mocks.request.mock.calls[1]![1].signal as AbortSignal;
    view.unmount(); expect(signal.aborted).toBe(true); expect(busy).toHaveBeenLastCalledWith(false);
    await act(async () => pending.resolve({ unblocked: true, blockId: account.id }));
    render(<BlockedAccounts />);
    await screen.findByRole("heading", { name: "No blocked accounts" });
    expect(screen.queryByText("Meera Sen has been unblocked.")).toBeNull();
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });
});
