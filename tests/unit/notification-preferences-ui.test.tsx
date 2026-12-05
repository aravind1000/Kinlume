// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { NotificationPreferencesPanel } from "@/components/nexus/notification-preferences-panel";
import { NexusApiError } from "@/components/nexus/api-client";

const categories = [
  "CONNECTIONS",
  "MESSAGES",
  "OPPORTUNITIES",
  "CIRCLES",
  "EVENTS",
  "CONSTELLATIONS",
  "RECOMMENDATIONS",
  "SECURITY",
  "LEGAL",
] as const;

function settings(revision = "8") {
  return {
    settings: {
      revision,
      globalEmailUnsubscribed: false,
      globalEmailUnsubscribedAt: null,
      timezone: "Asia/Kolkata",
      timezoneSource: "PROFILE",
      quietHoursStartMinute: null,
      quietHoursEndMinute: null,
      categories: categories.map((category) => ({
        category,
        mode: "IMMEDIATE",
        locked: category === "SECURITY" || category === "LEGAL",
      })),
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function load(onBusyChange?: (busy: boolean) => void) {
  mocks.request.mockResolvedValueOnce(settings());
  const view = render(<NotificationPreferencesPanel onBusyChange={onBusyChange} />);
  await screen.findByText("Profile timezone: Asia/Kolkata");
  return view;
}
function changeMessages(mode = "DAILY") { fireEvent.change(screen.getByLabelText("Messages email frequency"), { target: { value: mode } }); }
function save() { fireEvent.click(screen.getByRole("button", { name: "Save email preferences" })); }
function confirmedMessages(mode = "DAILY", revision = "9") {
  const response = settings(revision);
  response.settings.categories.find(({ category }) => category === "MESSAGES")!.mode = mode;
  return response;
}

describe("notification preference settings UI", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("shows all working email categories and locks essential delivery", async () => {
    mocks.request.mockResolvedValueOnce(settings());
    render(<NotificationPreferencesPanel />);
    expect(await screen.findByText("Profile timezone: Asia/Kolkata")).toBeTruthy();
    expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("disabled", false);
    expect(screen.getByLabelText("Security email frequency")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Legal email frequency")).toHaveProperty("disabled", true);
    expect(screen.queryByText(/push/i)).toBeNull();
  });

  it("submits a revisioned complete snapshot with minute-precise quiet hours", async () => {
    mocks.request.mockResolvedValueOnce(settings());
    const confirmed = settings("9");
    confirmed.settings.categories.find(({ category }) => category === "MESSAGES")!.mode = "DAILY";
    mocks.request.mockResolvedValueOnce({ settings: { ...confirmed.settings, quietHoursStartMinute: 1_350, quietHoursEndMinute: 375 } });
    render(<NotificationPreferencesPanel />);
    await screen.findByText("Profile timezone: Asia/Kolkata");
    fireEvent.change(screen.getByLabelText("Messages email frequency"), { target: { value: "DAILY" } });
    fireEvent.change(screen.getByLabelText("Quiet hours start"), { target: { value: "22:30" } });
    fireEvent.change(screen.getByLabelText("Quiet hours end"), { target: { value: "06:15" } });
    fireEvent.click(screen.getByRole("button", { name: "Save email preferences" }));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    const body = JSON.parse(String(mocks.request.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({
      revision: "8",
      globalEmailUnsubscribed: false,
      quietHoursStartMinute: 1_350,
      quietHoursEndMinute: 375,
    });
    expect(body.categories).toHaveLength(9);
    expect(body.categories.find((row: { category: string }) => row.category === "MESSAGES")).toEqual({ category: "MESSAGES", mode: "DAILY" });
    expect((await screen.findByRole("status")).textContent).toContain("Email preferences saved");
  });

  it("does not send incomplete quiet hours and recovers from a stale revision by reloading", async () => {
    mocks.request.mockResolvedValueOnce(settings());
    render(<NotificationPreferencesPanel />);
    await screen.findByText("Profile timezone: Asia/Kolkata");
    fireEvent.change(screen.getByLabelText("Quiet hours start"), { target: { value: "22:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save email preferences" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Set both quiet-hour times");
    expect(mocks.request).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Quiet hours end"), { target: { value: "06:15" } });
    mocks.request.mockRejectedValueOnce(Object.assign(new Error("changed"), { status: 409 }));
    fireEvent.click(screen.getByRole("button", { name: "Save email preferences" }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed in another session");

    mocks.request.mockResolvedValueOnce(settings("10"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload email preferences" })); });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Profile timezone: Asia/Kolkata")).toBeTruthy();
  });

  it("starts clean, protects unsaved changes, and resets to the real loaded snapshot without a request", async () => {
    await load();
    expect(screen.getAllByRole("combobox")).toHaveLength(9);
    expect(screen.getByRole("button", { name: "Save email preferences" })).toHaveProperty("disabled", true);
    changeMessages(); fireEvent.click(screen.getByRole("checkbox", { name: "Pause all optional email" }));
    fireEvent.change(screen.getByLabelText("Quiet hours start"), { target: { value: "22:00" } });
    fireEvent.change(screen.getByLabelText("Quiet hours end"), { target: { value: "06:00" } });
    expect(screen.getByText(/set to pause when you save/)).toBeDefined();
    const dirtyUnload = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(dirtyUnload); expect(dirtyUnload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reset email changes" }));
    expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("value", "IMMEDIATE");
    expect(screen.getByLabelText("Pause all optional email")).toHaveProperty("checked", false);
    expect(screen.getByLabelText("Quiet hours start")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Quiet hours end")).toHaveProperty("value", "");
    expect(screen.getByRole("button", { name: "Save email preferences" })).toHaveProperty("disabled", true);
    const cleanUnload = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(cleanUnload); expect(cleanUnload.defaultPrevented).toBe(false);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("synchronously prevents duplicate saves and disables conflicting input while awaiting confirmation", async () => {
    const busy = vi.fn(); await load(busy); changeMessages();
    const saving = deferred<ReturnType<typeof settings>>(); mocks.request.mockReturnValueOnce(saving.promise);
    const form = screen.getByRole("form", { name: "Email notification preferences" });
    fireEvent.submit(form); fireEvent.submit(form);
    expect(mocks.request).toHaveBeenCalledTimes(2); expect(busy).toHaveBeenLastCalledWith(true);
    for (const input of Array.from(form.querySelectorAll("input, select, button"))) expect(input).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Messages email frequency"), { target: { value: "OFF" } });
    expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("value", "DAILY");
    await act(async () => saving.resolve(confirmedMessages()));
    expect((await screen.findByRole("status")).textContent).toContain("Email preferences saved"); expect(busy).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button", { name: "Save email preferences" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Reset email changes" })).toHaveProperty("disabled", true);
  });

  it("reports actual dirty state through edits, reset, confirmed save, and unmount", async () => {
    const changed = vi.fn(); mocks.request.mockResolvedValueOnce(settings());
    const view = render(<NotificationPreferencesPanel onDirtyChange={changed} />);
    await screen.findByText("Profile timezone: Asia/Kolkata"); expect(changed).toHaveBeenLastCalledWith(false);
    changeMessages(); expect(changed).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Reset email changes" })); expect(changed).toHaveBeenLastCalledWith(false);
    changeMessages(); expect(changed).toHaveBeenLastCalledWith(true);
    mocks.request.mockResolvedValueOnce(confirmedMessages()); save(); await screen.findByRole("status"); expect(changed).toHaveBeenLastCalledWith(false);
    changeMessages("WEEKLY"); expect(changed).toHaveBeenLastCalledWith(true);
    view.unmount(); expect(changed).toHaveBeenLastCalledWith(false);
  });

  it("clears the parent dirty signal after access loss", async () => {
    const changed = vi.fn(); mocks.request.mockResolvedValueOnce(settings()); render(<NotificationPreferencesPanel onDirtyChange={changed} />);
    await screen.findByText("Profile timezone: Asia/Kolkata"); changeMessages(); expect(changed).toHaveBeenLastCalledWith(true);
    mocks.request.mockRejectedValueOnce(new NexusApiError("Sign in again.", 401)); save(); await screen.findByRole("link", { name: "Sign in" });
    await waitFor(() => expect(changed).toHaveBeenLastCalledWith(false));
  });

  it("keeps a failed draft available for retry and uses the confirmed revision for the next save", async () => {
    await load(); changeMessages(); mocks.request.mockRejectedValueOnce(new NexusApiError("Please try again.", 503)); save();
    expect((await screen.findByRole("alert")).textContent).toBe("Please try again.");
    expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("value", "DAILY");
    expect(screen.queryByRole("status")).toBeNull();
    mocks.request.mockResolvedValueOnce(confirmedMessages()); save(); await screen.findByRole("status");
    changeMessages("WEEKLY"); mocks.request.mockResolvedValueOnce(confirmedMessages("WEEKLY", "10")); save(); await screen.findByRole("status");
    const body = JSON.parse(String(mocks.request.mock.calls.at(-1)?.[1]?.body)); expect(body.revision).toBe("9");
    expect(body.categories.find((row: { category: string }) => row.category === "MESSAGES").mode).toBe("WEEKLY");
  });

  it.each([
    ["malformed body", {}], ["unchanged revision", confirmedMessages("DAILY", "8")],
    ["unexpected revision", confirmedMessages("DAILY", "10")], ["missing persisted choice", settings("9")],
  ])("does not claim a save succeeded with %s", async (_name, response) => {
    await load(); changeMessages(); mocks.request.mockResolvedValueOnce(response); save();
    expect((await screen.findByRole("alert")).textContent).toContain("did not confirm these changes");
    expect(screen.queryByRole("status")).toBeNull(); expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("value", "DAILY");
    expect(screen.getByRole("button", { name: "Save email preferences" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Reload email preferences" })).toBeDefined();
    fireEvent.submit(screen.getByRole("form")); expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("keeps essential modes locked even when change events are dispatched programmatically", async () => {
    await load(); fireEvent.change(screen.getByLabelText("Security email frequency"), { target: { value: "OFF" } });
    changeMessages(); mocks.request.mockResolvedValueOnce(confirmedMessages()); save(); await screen.findByRole("status");
    const body = JSON.parse(String(mocks.request.mock.calls.at(-1)?.[1]?.body));
    expect(body.categories.filter((row: { category: string }) => ["SECURITY", "LEGAL"].includes(row.category))).toEqual([{ category: "SECURITY", mode: "IMMEDIATE" }, { category: "LEGAL", mode: "IMMEDIATE" }]);
  });

  it.each([401, 403, 404])("clears notification drafts after a %s mutation denial", async (status) => {
    await load(); changeMessages(); mocks.request.mockRejectedValueOnce(new NexusApiError("Preferences are no longer available.", status)); save();
    expect((await screen.findByRole("alert")).textContent).toBe("Preferences are no longer available.");
    expect(screen.queryByRole("form")).toBeNull(); expect(screen.queryByRole("combobox")).toBeNull(); expect(screen.queryByText("Profile timezone: Asia/Kolkata")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry loading email preferences" })).toBeNull();
    expect(screen.getByRole("link", { name: status === 401 ? "Sign in" : "Return to settings" }).getAttribute("href")).toBe(status === 401 ? "/login" : "/settings");
    // The denial render precedes the passive cleanup of the unsaved-draft guard.
    await waitFor(() => {
      const unloading = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unloading);
      expect(unloading.defaultPrevented).toBe(false);
    });
  });

  it.each([401, 403, 404])("shows no editable preferences after a %s read denial", async (status) => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Access denied.", status)); render(<NotificationPreferencesPanel />);
    await screen.findByRole("alert"); expect(screen.queryByRole("form")).toBeNull(); expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: status === 401 ? "Sign in" : "Return to settings" })).toBeDefined();
  });

  it.each([
    ["empty revision", { revision: "" }], ["malformed revision", { revision: "hello" }], ["fractional revision", { revision: "8.5" }],
    ["overflow revision", { revision: "9223372036854775808" }], ["zero revision", { revision: "0" }],
    ["negative quiet time", { quietHoursStartMinute: -1, quietHoursEndMinute: 60 }],
    ["late quiet time", { quietHoursStartMinute: 1_440, quietHoursEndMinute: 60 }],
    ["fractional quiet time", { quietHoursStartMinute: 1.5, quietHoursEndMinute: 60 }],
    ["partial quiet time", { quietHoursStartMinute: 0, quietHoursEndMinute: null }],
    ["equal quiet time", { quietHoursStartMinute: 60, quietHoursEndMinute: 60 }],
    ["invalid timezone", { timezone: "Unknown/Timezone" }], ["invalid fallback", { timezoneSource: "UTC_FALLBACK" }],
    ["inconsistent pause", { globalEmailUnsubscribed: true }], ["invalid pause timestamp", { globalEmailUnsubscribed: true, globalEmailUnsubscribedAt: "yesterday" }],
    ["missing category", { categories: settings().settings.categories.slice(1) }],
    ["duplicate category", { categories: settings().settings.categories.map((row, index) => index === 1 ? settings().settings.categories[0]! : row) }],
    ["unknown extra category", { categories: [...settings().settings.categories, { category: "UNKNOWN", mode: "IMMEDIATE", locked: false }] }],
    ["unlocked essential", { categories: settings().settings.categories.map((row) => row.category === "SECURITY" ? { ...row, locked: false } : row) }],
    ["locked optional", { categories: settings().settings.categories.map((row) => row.category === "MESSAGES" ? { ...row, locked: true } : row) }],
    ["disabled essential", { categories: settings().settings.categories.map((row) => row.category === "LEGAL" ? { ...row, mode: "OFF" } : row) }],
  ])("fails closed on %s instead of inventing editable defaults", async (_name, invalid) => {
    mocks.request.mockResolvedValueOnce({ settings: { ...settings().settings, ...invalid } }); render(<NotificationPreferencesPanel />);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded safely");
    expect(screen.queryByRole("form")).toBeNull(); expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry loading email preferences" })).toBeDefined();
  });

  it("retries reads without duplicate clicks and accepts an explicit UTC fallback", async () => {
    mocks.request.mockRejectedValueOnce(new Error("offline")); render(<NotificationPreferencesPanel />); await screen.findByRole("alert");
    const reading = deferred<unknown>(); mocks.request.mockReturnValueOnce(reading.promise);
    const retry = screen.getByRole("button", { name: "Retry loading email preferences" }); fireEvent.click(retry); fireEvent.click(retry);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    await act(async () => reading.resolve({ settings: { ...settings().settings, timezone: "UTC", timezoneSource: "UTC_FALLBACK" } }));
    await screen.findByText("Timezone: UTC fallback"); expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves a global pause without dropping individual categories", async () => {
    await load(); fireEvent.click(screen.getByLabelText("Pause all optional email"));
    mocks.request.mockResolvedValueOnce({ settings: { ...settings("9").settings, globalEmailUnsubscribed: true, globalEmailUnsubscribedAt: "2026-10-01T12:00:00.000Z" } }); save();
    await screen.findByRole("status"); expect(screen.getByText(/Optional email is paused/)).toBeDefined();
    const body = JSON.parse(String(mocks.request.mock.calls.at(-1)?.[1]?.body)); expect(body.globalEmailUnsubscribed).toBe(true); expect(body.categories).toHaveLength(9);
    expect(screen.getByLabelText("Messages email frequency")).toHaveProperty("disabled", false);
  });

  it("accepts midnight precision and clears both quiet-hour values together", async () => {
    await load();
    fireEvent.change(screen.getByLabelText("Quiet hours start"), { target: { value: "00:00" } }); fireEvent.change(screen.getByLabelText("Quiet hours end"), { target: { value: "23:59" } });
    mocks.request.mockResolvedValueOnce({ settings: { ...settings("9").settings, quietHoursStartMinute: 0, quietHoursEndMinute: 1_439 } }); save(); await screen.findByRole("status");
    expect(JSON.parse(String(mocks.request.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ quietHoursStartMinute: 0, quietHoursEndMinute: 1_439 });
    fireEvent.click(screen.getByRole("button", { name: "Clear quiet hours" }));
    expect(screen.getByLabelText("Quiet hours start")).toHaveProperty("value", ""); expect(screen.getByLabelText("Quiet hours end")).toHaveProperty("value", "");
    mocks.request.mockResolvedValueOnce(settings("10")); save(); await screen.findByRole("status");
    expect(JSON.parse(String(mocks.request.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ quietHoursStartMinute: null, quietHoursEndMinute: null });
  });

  it("focuses invalid quiet hours and does not send equal start and end times", async () => {
    await load(); fireEvent.change(screen.getByLabelText("Quiet hours start"), { target: { value: "22:00" } }); save();
    expect(document.activeElement).toBe(screen.getByLabelText("Quiet hours end"));
    fireEvent.change(screen.getByLabelText("Quiet hours end"), { target: { value: "22:00" } }); save();
    expect((await screen.findByRole("alert")).textContent).toContain("two different valid times"); expect(document.activeElement).toBe(screen.getByLabelText("Quiet hours start"));
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("aborts pending reads and saves on unmount without late success callbacks", async () => {
    const reading = deferred<unknown>(); mocks.request.mockReturnValueOnce(reading.promise); const initial = render(<NotificationPreferencesPanel />);
    const readSignal = mocks.request.mock.calls[0]![1].signal as AbortSignal; initial.unmount(); expect(readSignal.aborted).toBe(true); await act(async () => reading.resolve(settings()));
    const busy = vi.fn(); const view = await load(busy); changeMessages();
    const saving = deferred<unknown>(); mocks.request.mockReturnValueOnce(saving.promise); save(); const signal = mocks.request.mock.calls.at(-1)![1].signal as AbortSignal;
    expect(busy).toHaveBeenLastCalledWith(true); view.unmount(); expect(signal.aborted).toBe(true); expect(busy).toHaveBeenLastCalledWith(false);
    const calls = busy.mock.calls.length; await act(async () => saving.resolve(confirmedMessages())); expect(busy).toHaveBeenCalledTimes(calls);
  });
});
