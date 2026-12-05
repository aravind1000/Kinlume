// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), params: new URLSearchParams(), emailMount: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.params, useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("next/link", () => ({ default: ({ children, scroll: _scroll, ...props }: React.ComponentProps<"a"> & { scroll?: boolean }) => { void _scroll; return <a {...props}>{children}</a>; } }));
vi.mock("@/components/nexus/account-security", () => ({ AccountSecurity: ({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) => {
  const [password, setPassword] = React.useState("");
  React.useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  return <div><label>Mock current password<input value={password} onChange={(event) => setPassword(event.target.value)} /></label><button onClick={() => onBusyChange?.(true)}>Start account action</button><button onClick={() => onBusyChange?.(false)}>Finish account action</button></div>;
} }));
vi.mock("@/components/nexus/notification-preferences-panel", () => ({ NotificationPreferencesPanel: ({ onBusyChange, onDirtyChange }: { onBusyChange?: (busy: boolean) => void; onDirtyChange?: (dirty: boolean) => void }) => {
  const [draft, setDraft] = React.useState("");
  React.useEffect(() => { mocks.emailMount(); }, []);
  React.useEffect(() => { onDirtyChange?.(Boolean(draft)); return () => onDirtyChange?.(false); }, [draft, onDirtyChange]);
  return <section aria-label="Email preferences"><label>Mock email draft<input value={draft} onChange={(event) => setDraft(event.target.value)} /></label><button onClick={() => onBusyChange?.(true)}>Start email save</button><button onClick={() => onBusyChange?.(false)}>Finish email save</button></section>;
} }));
vi.mock("@/components/nexus/settings-appearance", () => ({ SettingsAppearance: () => <div>Device appearance controls</div> }));
vi.mock("@/components/nexus/blocked-accounts", () => ({ BlockedAccounts: ({ onBusyChange }: { onBusyChange?: (busy: boolean) => void }) => <section aria-label="Blocked accounts"><button onClick={() => onBusyChange?.(true)}>Start unblock action</button><button onClick={() => onBusyChange?.(false)}>Finish unblock action</button></section> }));
vi.mock("@/components/nexus/settings-plan-panel", () => ({ SettingsPlanPanel: () => <section aria-label="Live plan overview"><h2>Kinlume FREE</h2><a href="/billing">Plans &amp; billing</a></section> }));
import { SettingsExperience } from "@/components/nexus/settings-experience";
import { effectiveLocation, parseSettings, settingsDraft, settingsPatch, settingsPatchConfirmed, type SettingsUser, type SettingsVisibility } from "@/components/nexus/settings-data";
import { NexusApiError } from "@/components/nexus/api-client";
import { NEXION_PROFILE_CHANGED_EVENT } from "@/components/nexus/profile-events";

function fixture(): { user: SettingsUser } {
  return { user: {
    id: "settings-owner", email: "asha@nexus.test", role: "USER", planCode: "PRO", emailVerifiedAt: "2026-10-01T10:00:00.000Z",
    discoverable: true, discoveryMode: "HIDDEN",
    profile: { firstName: "Asha", lastName: "Rao", avatarUrl: "/api/media/actual-photo", timezone: "Asia/Kolkata" },
    preference: { anonymousIntroductions: true, readReceipts: true, messagingPermission: "CONNECTIONS", presenceVisibility: "CONNECTIONS",
      defaultProfileVisibility: "PUBLIC", defaultGoalVisibility: "MATCHING_ONLY", defaultNeedVisibility: "PRIVATE",
      defaultOfferVisibility: "CONNECTIONS_ONLY", locationVisibility: "PUBLIC" },
    profilePrivacy: [{ field: "bio", visibility: "PRIVATE" }, { field: "location", visibility: "CONNECTIONS_ONLY" }],
  } };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }
function navigate(view: ReturnType<typeof render>, tab: string) { mocks.params = new URLSearchParams({ tab }); view.rerender(<SettingsExperience />); }
function select(label: string, value: string) { fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } }); }
function saveButton() { return screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement; }

describe("settings data contracts", () => {
  it("parses the actual saved values without applying optimistic defaults", () => {
    expect(parseSettings(fixture())).toEqual(fixture().user);
    expect(settingsPatch(fixture().user, settingsDraft(fixture().user))).toEqual({});
  });

  it.each([
    { user: null },
    { user: { ...fixture().user, preference: null } },
    { user: { ...fixture().user, discoverable: undefined } },
    { user: { ...fixture().user, discoveryMode: "MAYBE" } },
    { user: { ...fixture().user, preference: { ...fixture().user.preference, presenceVisibility: undefined } } },
    { user: { ...fixture().user, preference: { ...fixture().user.preference, messagingPermission: "EVERYONE" } } },
    { user: { ...fixture().user, email: "not-an-email" } },
    { user: { ...fixture().user, profilePrivacy: [{ field: "location", visibility: "PRIVATE" }, { field: "location", visibility: "PUBLIC" }] } },
  ])("rejects incomplete or ambiguous saved settings: %j", (payload) => { expect(parseSettings(payload)).toBeNull(); });

  it("preserves independent discoverability and hidden-mode settings on unrelated changes", () => {
    const user = fixture().user; const draft = settingsDraft(user); draft.preferences.anonymousIntroductions = false;
    expect(settingsPatch(user, draft)).toEqual({ preferences: { anonymousIntroductions: false } });
    expect(draft.discoveryMode).toBe("HIDDEN"); expect(draft.discoverable).toBe(true);
    draft.discoverable = false;
    expect(settingsPatch(user, draft)).toEqual({ discoverable: false, preferences: { anonymousIntroductions: false } });
    expect(user.discoverable).toBe(true); expect(user.preference.anonymousIntroductions).toBe(true);
  });

  it("does not rewrite CONNECTIONS permission or individual privacy overrides while changing a default", () => {
    const user = fixture().user; const draft = settingsDraft(user); draft.preferences.defaultNeedVisibility = "PUBLIC";
    expect(settingsPatch(user, draft)).toEqual({ preferences: { defaultNeedVisibility: "PUBLIC" } });
    expect(draft.preferences.messagingPermission).toBe("CONNECTIONS");
    expect(user.profilePrivacy).toEqual(fixture().user.profilePrivacy);
  });

  it.each<[SettingsVisibility, SettingsVisibility, SettingsVisibility]>([
    ["PRIVATE", "PUBLIC", "PRIVATE"], ["PUBLIC", "CONNECTIONS_ONLY", "CONNECTIONS_ONLY"],
    ["CONNECTIONS_ONLY", "MATCHING_ONLY", "MATCHING_ONLY"], ["PUBLIC", "PUBLIC", "PUBLIC"],
  ])("shows the restrictive location intersection of field %s and preference %s as %s", (field, preference, expected) => {
    const user = fixture().user; user.profilePrivacy = [{ field: "location", visibility: field }]; user.preference.locationVisibility = preference;
    expect(effectiveLocation(user, settingsDraft(user))).toBe(expected);
  });

  it("respects inherited profile privacy until a location choice explicitly overrides both rules", () => {
    const user = fixture().user; user.profilePrivacy = [{ field: "bio", visibility: "PRIVATE" }]; user.preference.defaultProfileVisibility = "PRIVATE";
    const draft = settingsDraft(user);
    expect(effectiveLocation(user, draft)).toBe("PRIVATE");
    draft.preferences.defaultProfileVisibility = "MATCHING_ONLY";
    expect(effectiveLocation(user, draft)).toBe("MATCHING_ONLY");
    expect(settingsPatch(user, draft)).toEqual({ preferences: { defaultProfileVisibility: "MATCHING_ONLY" } });
    draft.locationOverride = "PUBLIC";
    expect(effectiveLocation(user, draft)).toBe("PUBLIC");
    expect(settingsPatch(user, draft)).toEqual({ preferences: { defaultProfileVisibility: "MATCHING_ONLY", locationVisibility: "PUBLIC" }, fieldPrivacy: { location: "PUBLIC" } });
  });

  it("normalizes both gates after an explicit location choice while leaving untouched settings unchanged", () => {
    const user = fixture().user; const draft = settingsDraft(user); draft.locationOverride = "CONNECTIONS_ONLY";
    expect(settingsPatch(user, draft)).toEqual({ preferences: { locationVisibility: "CONNECTIONS_ONLY" }, fieldPrivacy: { location: "CONNECTIONS_ONLY" } });
    expect(settingsPatch(user, settingsDraft(user))).toEqual({}); expect(user.preference.locationVisibility).toBe("PUBLIC");
  });

  it("confirms every requested value, including field rules, against the saved snapshot", () => {
    const user = fixture().user;
    expect(settingsPatchConfirmed(user, { discoverable: true, discoveryMode: "HIDDEN", preferences: { messagingPermission: "CONNECTIONS" }, fieldPrivacy: { location: "CONNECTIONS_ONLY" } })).toBe(true);
    expect(settingsPatchConfirmed(user, { discoverable: false })).toBe(false);
    expect(settingsPatchConfirmed(user, { discoveryMode: "VISIBLE" })).toBe(false);
    expect(settingsPatchConfirmed(user, { preferences: { messagingPermission: "REQUESTS" } })).toBe(false);
    expect(settingsPatchConfirmed(user, { fieldPrivacy: { location: "PUBLIC" } })).toBe(false);
  });
});

describe("compact settings workspace", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.params = new URLSearchParams(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("places blocked accounts only in Privacy and guards navigation during unblocking", async () => {
    mocks.request.mockResolvedValue(fixture());
    const view = render(<SettingsExperience />);
    await screen.findByRole("heading", { name: "Discovery preferences" });
    expect(screen.queryByRole("region", { name: "Blocked accounts" })).toBeNull();
    navigate(view, "privacy");
    expect(screen.getByRole("region", { name: "Blocked accounts" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Start unblock action" }));
    for (const link of within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("link")) expect(link.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Finish unblock action" }));
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("shows a loading state instead of editable defaults and renders only the selected saved section", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise); render(<SettingsExperience />);
    expect(screen.getByText("Loading your settings…")).toBeDefined(); expect(screen.queryByRole("checkbox")).toBeNull();
    await act(async () => pending.resolve(fixture()));
    expect(screen.getByRole("heading", { name: "Discovery preferences" })).toBeDefined();
    expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("combobox", { name: "Discovery mode" }) as HTMLSelectElement).value).toBe("HIDDEN");
    expect(saveButton().disabled).toBe(true); expect(screen.queryByRole("heading", { name: "Visibility & privacy" })).toBeNull();
    expect(screen.queryByLabelText("Mock current password")).toBeNull(); expect(mocks.emailMount).not.toHaveBeenCalled();
  });

  it("fails closed on a malformed read and allows a verified retry", async () => {
    mocks.request.mockResolvedValueOnce({ user: { id: "settings-owner" } }).mockResolvedValueOnce(fixture()); render(<SettingsExperience />);
    const retry = await screen.findByRole("button", { name: "Retry loading settings" });
    expect(screen.getByRole("alert").textContent).toContain("No defaults");
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(retry); await screen.findByRole("heading", { name: "Discovery preferences" });
    expect(mocks.request).toHaveBeenCalledTimes(2); expect(saveButton().disabled).toBe(true);
  });

  it("shows an actual read error and retries without exposing stale controls", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Session unavailable", 401)).mockResolvedValueOnce(fixture()); render(<SettingsExperience />);
    expect((await screen.findByRole("alert")).textContent).toBe("Session unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry loading settings" })); await screen.findByRole("combobox", { name: "Discovery mode" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("submits a minimal delta once, preserves hidden mode/CONNECTIONS, and only announces the confirmed save", async () => {
    const pending = deferred<unknown>(); const changed = fixture(); changed.user.discoverable = false;
    mocks.request.mockResolvedValueOnce(fixture()).mockReturnValueOnce(pending.promise); const changedEvent = vi.fn(); window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent);
    try {
      render(<SettingsExperience />); fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" }));
      const button = saveButton(); act(() => { fireEvent.click(button); fireEvent.click(button); });
      expect(mocks.request).toHaveBeenCalledTimes(2); expect(changedEvent).not.toHaveBeenCalled();
      expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ discoverable: false });
      for (const link of within(screen.getByRole("navigation", { name: "Settings sections" })).getAllByRole("link")) expect(link.getAttribute("aria-disabled")).toBe("true");
      await act(async () => pending.resolve(changed));
      expect(screen.getByRole("status").textContent).toContain("Settings saved."); expect(saveButton().disabled).toBe(true); expect(changedEvent).toHaveBeenCalledOnce();
      expect((screen.getByRole("combobox", { name: "Discovery mode" }) as HTMLSelectElement).value).toBe("HIDDEN");
    } finally { window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent); }
  });

  it("saves a deliberate discovery-mode change without silently toggling discoverability", async () => {
    const saved = fixture(); saved.user.discoveryMode = "VISIBLE"; mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(saved);
    render(<SettingsExperience />); await screen.findByRole("combobox", { name: "Discovery mode" });
    select("Discovery mode", "VISIBLE"); fireEvent.click(saveButton()); await screen.findByRole("status");
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ discoveryMode: "VISIBLE" });
    expect(screen.getByText(/New introductions are paused because connection requests are restricted/)).toBeDefined();
  });

  it("saves the read-receipts preference independently and confirms the server value", async () => {
    mocks.params = new URLSearchParams("tab=communication");
    const saved = fixture(); saved.user.preference.readReceipts = false;
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(saved);
    render(<SettingsExperience />);
    const toggle = await screen.findByRole("checkbox", { name: "Read receipts" });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle); fireEvent.click(saveButton());
    await screen.findByText("Settings saved.");
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ preferences: { readReceipts: false } });
    expect((screen.getByRole("checkbox", { name: "Read receipts" }) as HTMLInputElement).checked).toBe(false);
    expect(saveButton().disabled).toBe(true);
  });

  it("preserves cross-section drafts and submits all changed settings without unrelated defaults", async () => {
    mocks.request.mockResolvedValueOnce(fixture()); const view = render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" }));
    navigate(view, "privacy"); select("New need visibility", "PUBLIC");
    navigate(view, "communication");
    expect((screen.getByRole("combobox", { name: "Connection requests" }) as HTMLSelectElement).value).toBe("CONNECTIONS");
    fireEvent.click(screen.getByRole("checkbox", { name: "Anonymous introductions" }));
    navigate(view, "discovery");
    expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(false);
    const saved = fixture(); saved.user.discoverable = false; saved.user.preference.defaultNeedVisibility = "PUBLIC"; saved.user.preference.anonymousIntroductions = false;
    mocks.request.mockResolvedValueOnce(saved); fireEvent.click(saveButton()); await screen.findByRole("status");
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ discoverable: false, preferences: { defaultNeedVisibility: "PUBLIC", anonymousIntroductions: false } });
  });

  it("shows the effective location rule and sends only a deliberate location change", async () => {
    mocks.params = new URLSearchParams("tab=privacy"); const saved = fixture(); saved.user.preference.locationVisibility = "PUBLIC"; saved.user.profilePrivacy[1]!.visibility = "PUBLIC";
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(saved); render(<SettingsExperience />);
    const location = await screen.findByRole("combobox", { name: "Location visibility" }); expect((location as HTMLSelectElement).value).toBe("CONNECTIONS_ONLY");
    select("Location visibility", "PUBLIC"); fireEvent.click(saveButton()); await screen.findByRole("status");
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toEqual({ preferences: { locationVisibility: "PUBLIC" }, fieldPrivacy: { location: "PUBLIC" } });
  });

  it("discards only local changes and restores all authoritative saved values", async () => {
    mocks.request.mockResolvedValue(fixture()); const view = render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); select("Discovery mode", "OPTED_OUT");
    navigate(view, "privacy"); select("Location visibility", "PUBLIC");
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect((screen.getByRole("combobox", { name: "Location visibility" }) as HTMLSelectElement).value).toBe("CONNECTIONS_ONLY"); expect(saveButton().disabled).toBe(true);
    navigate(view, "discovery"); expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("combobox", { name: "Discovery mode" }) as HTMLSelectElement).value).toBe("HIDDEN"); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("keeps the draft on a transient failed save and permits retry", async () => {
    const changed = fixture(); changed.user.discoverable = false;
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("Could not save right now.", 503)).mockResolvedValueOnce(changed);
    render(<SettingsExperience />); fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
    await screen.findByRole("alert"); expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(false);
    expect(saveButton().disabled).toBe(false); fireEvent.click(saveButton()); await screen.findByRole("status"); expect(mocks.request).toHaveBeenCalledTimes(3);
  });

  it.each([{}, { user: { ...fixture().user, id: "different-account" } }])("does not claim success on an invalid save confirmation %j", async (payload) => {
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(payload); render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toContain("could not be verified");
    expect(screen.queryByRole("status")).toBeNull(); expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(false);
  });

  it.each([401, 403, 404])("clears the settings and private drafts after save access loss HTTP %i", async (status) => {
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("Settings no longer accessible", status));
    render(<SettingsExperience />); fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
    await screen.findByRole("button", { name: "Retry loading settings" });
    expect(screen.queryByRole("checkbox")).toBeNull(); expect(screen.queryByRole("combobox")).toBeNull(); expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
  });

  it("rejects a well-formed snapshot that did not apply the requested change and requires a reload", async () => {
    const verified = fixture(); verified.user.discoverable = false;
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(fixture()).mockResolvedValueOnce(verified); render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
    const reload = await screen.findByRole("button", { name: "Reload saved settings" });
    expect(saveButton().disabled).toBe(true); expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(saveButton()); expect(mocks.request).toHaveBeenCalledTimes(2);
    fireEvent.click(reload);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reload saved settings" })).toBeNull());
    expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("Your saved preferences are up to date.")).toBeDefined(); expect(mocks.request).toHaveBeenCalledTimes(3);
  });

  it.each([0, 504])("requires read-after-write verification after an uncertain save outcome HTTP %i", async (status) => {
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("The save outcome is unknown.", status)); render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
    await screen.findByRole("button", { name: "Reload saved settings" });
    expect(saveButton().disabled).toBe(true); expect((screen.getByRole("button", { name: "Discard changes" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(saveButton()); expect(mocks.request).toHaveBeenCalledTimes(2); expect(screen.queryByRole("status")).toBeNull();
  });

  it("aborts a pending initial read and ignores it after unmount", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValue(pending.promise);
    const view = render(<SettingsExperience />); const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal; view.unmount();
    expect(signal?.aborted).toBe(true); await act(async () => pending.resolve(fixture()));
    expect(screen.queryByRole("heading", { name: "Discovery preferences" })).toBeNull();
  });

  it("aborts a pending save on unmount without dispatching a late identity change", async () => {
    const pending = deferred<unknown>(); const changedEvent = vi.fn(); window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent);
    mocks.request.mockResolvedValueOnce(fixture()).mockReturnValueOnce(pending.promise);
    try {
      const view = render(<SettingsExperience />); fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); fireEvent.click(saveButton());
      const signal = (mocks.request.mock.calls[1]![1] as RequestInit).signal; view.unmount(); expect(signal?.aborted).toBe(true);
      await act(async () => pending.resolve(fixture())); expect(changedEvent).not.toHaveBeenCalled();
    } finally { window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent); }
  });

  it("keeps unsaved preferences visible on plan/account tabs and offers discard without sending a request", async () => {
    mocks.request.mockResolvedValue(fixture()); const view = render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" })); navigate(view, "plan");
    expect(screen.getByText(/changes are not saved yet/)).toBeDefined(); expect(screen.getByRole("heading", { name: "Kinlume FREE" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Plans & billing" }).getAttribute("href")).toBe("/billing");
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" })); expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("preserves mounted email drafts across tab navigation but discards password fields", async () => {
    mocks.params = new URLSearchParams("tab=notifications"); mocks.request.mockResolvedValue(fixture()); const view = render(<SettingsExperience />);
    fireEvent.change(await screen.findByLabelText("Mock email draft"), { target: { value: "Unsaved email selection" } });
    navigate(view, "account"); fireEvent.change(screen.getByLabelText("Mock current password"), { target: { value: "Sensitive password" } });
    navigate(view, "privacy"); expect(screen.queryByLabelText("Mock current password")).toBeNull();
    navigate(view, "notifications"); expect((screen.getByLabelText("Mock email draft") as HTMLInputElement).value).toBe("Unsaved email selection"); expect(mocks.emailMount).toHaveBeenCalledOnce();
    navigate(view, "account"); expect((screen.getByLabelText("Mock current password") as HTMLInputElement).value).toBe("");
  });

  it("locks section links during a child account mutation and unlocks after it finishes", async () => {
    mocks.params = new URLSearchParams("tab=account"); mocks.request.mockResolvedValue(fixture()); render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Start account action" }));
    const link = within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: "Privacy" });
    expect(link.getAttribute("aria-disabled")).toBe("true");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true }); act(() => { link.dispatchEvent(click); }); expect(click.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Finish account action" })); expect(link.hasAttribute("aria-disabled")).toBe(false);
  });

  it("asks before losing a preference draft on outbound navigation and restores focus when staying", async () => {
    mocks.request.mockResolvedValue(fixture()); render(<SettingsExperience />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Appear in discovery" }));
    const link = screen.getByRole("link", { name: "View profile" }); link.focus(); fireEvent.click(link);
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" }); expect(mocks.push).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" })); expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(link);
    expect((screen.getByRole("checkbox", { name: "Appear in discovery" }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(link); fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard and leave" }));
    expect(mocks.push).toHaveBeenCalledWith("/profile"); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("warns about a retained email-only draft when leaving another Settings tab", async () => {
    mocks.params = new URLSearchParams("tab=notifications"); mocks.request.mockResolvedValue(fixture()); const view = render(<SettingsExperience />);
    fireEvent.change(await screen.findByLabelText("Mock email draft"), { target: { value: "Unsaved email preference" } });
    navigate(view, "plan"); fireEvent.click(screen.getByRole("link", { name: "Plans & billing" }));
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard and leave" })); expect(mocks.push).toHaveBeenCalledWith("/billing");
  });

  it("uses the discovery section for an unsupported URL tab", async () => {
    mocks.params = new URLSearchParams("tab=unknown"); mocks.request.mockResolvedValue(fixture()); render(<SettingsExperience />);
    await screen.findByRole("heading", { name: "Discovery preferences" });
    expect(within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name: "Discovery" }).getAttribute("aria-current")).toBe("page");
  });
});
