// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { profilePatchSchema } from "@/lib/validation/profile";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { push: vi.fn(), refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { ProfileEditor } from "@/components/nexus/profile-editor";
import { NEXION_PROFILE_CHANGED_EVENT } from "@/components/nexus/profile-events";
import { NexusApiError } from "@/components/nexus/api-client";

const fixture = () => ({ user: {
  id: "owner", profile: { firstName: "Navigator", lastName: "Member", headline: "Builder", bio: "Private biography", currentFocus: "A useful project", city: "Bengaluru", country: "India", countryCode: "IN", timezone: "Asia/Kolkata", languages: ["English", "Tamil"], avatarUrl: "/api/media/avatar", ageRange: "AGE_25_34", radiusBucket: "20km" },
  preference: { defaultProfileVisibility: "PUBLIC", defaultGoalVisibility: "PRIVATE", defaultNeedVisibility: "CONNECTIONS_ONLY", defaultOfferVisibility: "MATCHING_ONLY", locationVisibility: "PRIVATE" },
  profilePrivacy: [{ field: "bio", visibility: "PRIVATE" }, { field: "ageRange", visibility: "PRIVATE" }, { field: "location", visibility: "PUBLIC" }],
  goals: [{ id: "goal-link", goal: { name: "Launch the project" }, visibility: "PRIVATE", description: "Keep this private goal intact", status: "PAUSED", timeframe: "YEARLY" }],
  skills: [{ id: "skill-link", skill: { name: "TypeScript" }, visibility: "MATCHING_ONLY", proficiency: "EXPERT", verified: true, years: 8 }],
  interests: [{ id: "interest-link", interest: { name: "Photography" }, visibility: "PRIVATE" }],
  needs: [{ id: "need-link", need: { name: "Design feedback" }, visibility: "CONNECTIONS_ONLY", description: "A specific request", status: "COMPLETED" }],
  offers: [{ id: "offer-link", offer: { name: "Infrastructure advice" }, visibility: "PUBLIC", description: "A focused review", status: "ARCHIVED" }],
  projects: [{ project: { title: "An untouched project" } }], intents: [{ intent: { name: "An untouched intent" } }],
} });
async function load() { render(<ProfileEditor />); await screen.findByRole("heading", { name: "Edit your profile." }); }
function tab(name: string) { fireEvent.click(screen.getByRole("tab", { name })); }
function dirty() { fireEvent.change(screen.getByLabelText("Headline", { exact: true }), { target: { value: "A refined headline" } }); }
function save() { fireEvent.click(screen.getByRole("button", { name: "Save profile" })); }
function payload() { const call = mocks.request.mock.calls.find(([, init]) => init?.method === "PATCH"); expect(call).toBeDefined(); return JSON.parse(call![1].body as string) as Record<string, unknown>; }
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
beforeEach(() => { vi.resetAllMocks(); window.history.replaceState({}, "", "/profile/edit"); mocks.request.mockResolvedValue(fixture()); });
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); });

describe("Compact profile editor workspace", () => {
  it("uses one visible accessible section with keyboard navigation and no unnecessary save", async () => {
    await load(); expect(screen.getAllByRole("tab")).toHaveLength(7); expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect((screen.getByRole("button", { name: "Save profile" }) as HTMLButtonElement).disabled).toBe(true);
    const basics = screen.getByRole("tab", { name: "Basics" }); basics.focus(); fireEvent.keyDown(basics, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "About" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "About" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" }); expect(screen.getByRole("tab", { name: "Privacy" }).getAttribute("aria-selected")).toBe("true");
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it.each([["details", "Basics"], ["focus", "Focus"], ["goals", "Goals"], ["skills", "Skills & interests"], ["interests", "Skills & interests"], ["needs", "Needs & offers"], ["offers", "Needs & offers"], ["privacy", "Privacy"]])("opens the %s edit anchor", async (anchor, selected) => {
    window.history.replaceState({}, "", `/profile/edit#${anchor}`); await load();
    expect(screen.getByRole("tab", { name: selected }).getAttribute("aria-selected")).toBe("true");
  });

  it("preserves every graph list and hidden status without submitting unrelated profile values", async () => {
    await load(); dirty(); save(); await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/profile"));
    const input = payload(); expect(profilePatchSchema.safeParse(input).success).toBe(true);
    expect(input).toEqual({ headline: "A refined headline", identityGraph: {
      goals: [{ name: "Launch the project", visibility: "PRIVATE", description: "Keep this private goal intact", status: "PAUSED" }],
      skills: [{ name: "TypeScript", visibility: "MATCHING_ONLY", proficiency: "EXPERT" }], interests: [{ name: "Photography", visibility: "PRIVATE" }],
      needs: [{ name: "Design feedback", visibility: "CONNECTIONS_ONLY", description: "A specific request", status: "COMPLETED" }], offers: [{ name: "Infrastructure advice", visibility: "PUBLIC", description: "A focused review", status: "ARCHIVED" }],
    } });
    expect(JSON.stringify(input)).not.toMatch(/clientKey|radiusBucket|projects|intents|verified|years/);
  });

  it("shows effective location privacy and updates both gates only on explicit change", async () => {
    await load(); tab("Privacy");
    expect((screen.getByLabelText("location visibility") as HTMLSelectElement).value).toBe("PRIVATE");
    expect((screen.getByLabelText("ageRange visibility") as HTMLSelectElement).value).toBe("PRIVATE");
    fireEvent.change(screen.getByLabelText("location visibility"), { target: { value: "CONNECTIONS_ONLY" } }); save();
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalled());
    expect(payload()).toMatchObject({ fieldPrivacy: { location: "CONNECTIONS_ONLY" }, preferences: { locationVisibility: "CONNECTIONS_ONLY" } });
    expect(payload().fieldPrivacy).toEqual({ location: "CONNECTIONS_ONLY" });
  });

  it("uses graph-specific defaults and keeps status and proficiency controls functional", async () => {
    await load(); tab("Goals"); fireEvent.click(screen.getByRole("button", { name: "Add goal" }));
    expect((screen.getByLabelText("goals 2 visibility") as HTMLSelectElement).value).toBe("PRIVATE");
    fireEvent.change(screen.getByLabelText("goals entry 2"), { target: { value: "New goal" } }); fireEvent.change(screen.getByLabelText("goals 2 status"), { target: { value: "PAUSED" } });
    tab("Needs & offers"); fireEvent.click(screen.getByRole("button", { name: "Add need" }));
    expect((screen.getByLabelText("needs 2 visibility") as HTMLSelectElement).value).toBe("CONNECTIONS_ONLY"); fireEvent.change(screen.getByLabelText("needs entry 2"), { target: { value: "A new need" } });
    fireEvent.click(screen.getByRole("button", { name: "Add offer" })); expect((screen.getByLabelText("offers 2 visibility") as HTMLSelectElement).value).toBe("MATCHING_ONLY"); fireEvent.change(screen.getByLabelText("offers entry 2"), { target: { value: "A new offer" } });
    tab("Skills & interests"); fireEvent.change(screen.getByLabelText("Skill 1 proficiency"), { target: { value: "ADVANCED" } }); save();
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalled());
    expect(payload().identityGraph).toMatchObject({ goals: [expect.anything(), { name: "New goal", visibility: "PRIVATE", status: "PAUSED" }], skills: [{ name: "TypeScript", visibility: "MATCHING_ONLY", proficiency: "ADVANCED" }] });
  });

  it("enforces graph limits and restores focus after removing a row", async () => {
    const data = fixture(); data.user.skills = Array.from({ length: 30 }, (_, index) => ({ ...data.user.skills[0]!, id: `skill-${index}`, skill: { name: `Skill ${index}` } })); mocks.request.mockResolvedValue(data);
    await load(); tab("Skills & interests"); expect((screen.getByRole("button", { name: "Add skill" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove skills 1" }));
    expect((screen.getByRole("button", { name: "Add skill" }) as HTMLButtonElement).disabled).toBe(false); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add skill" }));
  });

  it("validates duplicate graph names and directs focus to the relevant section", async () => {
    await load(); tab("Skills & interests"); fireEvent.click(screen.getByRole("button", { name: "Add skill" })); fireEvent.change(screen.getByLabelText("skills entry 2"), { target: { value: "TYPESCRIPT" } }); tab("About"); save();
    expect((await screen.findByRole("alert")).textContent).toContain("Each entry must have a different name");
    expect(screen.getByRole("tab", { name: "Skills & interests" }).getAttribute("aria-selected")).toBe("true"); expect(document.activeElement).toBe(screen.getByLabelText("skills entry 1")); expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("validates empty names and language limits before sending", async () => {
    await load(); fireEvent.change(screen.getByLabelText("First name", { exact: true }), { target: { value: " " } }); save(); expect((await screen.findByRole("alert")).textContent).toContain("First name"); expect(mocks.request).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("First name", { exact: true }), { target: { value: "Navigator" } }); fireEvent.change(screen.getByLabelText("Languages (comma separated)"), { target: { value: Array.from({ length: 21 }, (_, index) => `Language ${index}`).join(",") } }); save();
    expect((await screen.findByRole("alert")).textContent).toContain("Languages"); expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("confirms dirty cancellation, retains edits when dismissed and guards browser unload", async () => {
    await load(); dirty(); const unloading = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(unloading); expect(unloading.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(screen.getByRole("dialog", { name: "Discard profile changes?" })).toBeDefined(); expect(mocks.router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" })); expect((screen.getByLabelText("Headline", { exact: true }) as HTMLInputElement).value).toBe("A refined headline");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" })); fireEvent.click(screen.getByRole("button", { name: "Discard changes" })); expect(mocks.router.push).toHaveBeenCalledWith("/profile");
  });

  it("does not prompt for cancellation when clean", async () => {
    await load(); fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(mocks.router.push).toHaveBeenCalledWith("/profile"); expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("suppresses duplicate submissions and all conflicting mutations while pending", async () => {
    await load(); dirty(); const operation = deferred<ReturnType<typeof fixture>>(); mocks.request.mockReturnValueOnce(operation.promise);
    fireEvent.submit(screen.getByRole("form", { name: "Edit profile" })); fireEvent.submit(screen.getByRole("form", { name: "Edit profile" }));
    expect(mocks.request).toHaveBeenCalledTimes(2); expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true); expect(screen.getByLabelText("Headline", { exact: true }).closest("fieldset")?.disabled).toBe(true);
    await act(async () => operation.resolve(fixture())); expect(mocks.router.push).toHaveBeenCalledOnce();
  });

  it("retains failed edits and does not emit success for a malformed save response", async () => {
    await load(); dirty(); mocks.request.mockRejectedValueOnce(new Error("Try again later.")); save(); expect((await screen.findByRole("alert")).textContent).toBe("Try again later."); expect((screen.getByLabelText("Headline", { exact: true }) as HTMLInputElement).value).toBe("A refined headline"); expect(mocks.router.push).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ user: {} }); save(); expect((await screen.findByRole("alert")).textContent).toContain("save response was incomplete"); expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])("clears private drafts and actions after a %s save denial", async (status) => {
    await load(); dirty(); mocks.request.mockRejectedValueOnce(new NexusApiError("Profile access is no longer available.", status)); save();
    expect((await screen.findByRole("alert")).textContent).toBe("Profile access is no longer available.");
    expect(screen.queryByRole("form")).toBeNull(); expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
    expect(document.body.textContent).not.toContain("Private biography");
    expect(document.body.querySelector("input, textarea, img")).toBeNull();
    // The denied-state DOM commits before passive effects remove the previous
    // dirty-form guard. Wait for that cleanup, using a fresh event each time.
    await waitFor(() => {
      const unloading = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unloading);
      expect(unloading.defaultPrevented).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: status === 401 ? "Sign in" : "Return to profile" }));
    expect(mocks.router.push).toHaveBeenCalledWith(status === 401 ? "/login" : "/profile"); expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it.each(["upload", "delete"])("clears private data after denied photo %s", async (operation) => {
    await load(); dirty(); mocks.request.mockRejectedValueOnce(new NexusApiError("Sign in again.", 401));
    if (operation === "upload") fireEvent.change(screen.getByLabelText("Profile photo", { exact: true, selector: "input" }), { target: { files: [new File(["image"], "photo.png", { type: "image/png" })] } });
    else fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    await screen.findByRole("button", { name: "Sign in" }); expect(screen.queryByRole("form")).toBeNull();
    expect(document.body.querySelector("input, textarea, img")).toBeNull(); expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it("does not accept a save result from a different account", async () => {
    await load(); dirty(); const other = fixture(); other.user.id = "another-owner"; mocks.request.mockResolvedValueOnce(other); save();
    expect((await screen.findByRole("alert")).textContent).toContain("save response was incomplete"); expect(mocks.router.push).not.toHaveBeenCalled(); expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it.each([{}, { removed: false }])("requires confirmed server deletion before removing the photo: %j", async (response) => {
    await load(); mocks.request.mockResolvedValueOnce(response); fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    expect((await screen.findByRole("alert")).textContent).toContain("photo removal response was incomplete");
    expect(screen.getByRole("img", { name: "Navigator Member's avatar" }).querySelector("img")?.getAttribute("src")).toBe("/api/media/avatar");
    expect(mocks.router.refresh).not.toHaveBeenCalled(); expect(screen.getByRole("button", { name: "Remove photo" })).toBeDefined();
  });

  it.each([
    { id: "" }, { profile: {} },
    { profile: { ...fixture().user.profile, city: 123 } },
    { profile: { ...fixture().user.profile, languages: "English" } },
  ])("does not expose an editable form for an incomplete owner or malformed field: %j", async (invalid) => {
    mocks.request.mockResolvedValueOnce({ user: { ...fixture().user, ...invalid } }); await loadFailure();
    expect(screen.queryByRole("form")).toBeNull(); expect(screen.queryByRole("button", { name: "Save profile" })).toBeNull();
  });

  it.each([new File(["not an image"], "file.svg", { type: "image/svg+xml" }), new File([], "empty.png", { type: "image/png" })])("rejects unsupported or empty photos locally", async (file) => {
    await load(); fireEvent.change(screen.getByLabelText("Profile photo", { exact: true, selector: "input" }), { target: { files: [file] } }); expect(await screen.findByRole("alert")).toBeDefined(); expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it("rejects over-size photos and accepts the exact 8 MiB boundary without treating uploads as unsaved fields", async () => {
    await load(); const tooBig = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Profile photo", { exact: true, selector: "input" }), { target: { files: [tooBig] } }); expect((await screen.findByRole("alert")).textContent).toContain("8 MiB"); expect(mocks.request).toHaveBeenCalledTimes(1);
    mocks.request.mockResolvedValueOnce({ object: { url: "/api/media/new-photo" } }); const exact = new File([new Uint8Array(8 * 1024 * 1024)], "exact.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Profile photo", { exact: true, selector: "input" }), { target: { files: [exact] } });
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalledOnce()); expect((screen.getByRole("button", { name: "Save profile" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" })); expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fails closed on incomplete graph retrieval and retries the complete read", async () => {
    mocks.request.mockResolvedValueOnce({ user: { ...fixture().user, offers: undefined } }); await loadFailure();
    expect(screen.queryByRole("form")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "Retry profile" })); await screen.findByRole("heading", { name: "Edit your profile." }); expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("aborts pending reads and mutations and ignores late results after unmount", async () => {
    const reading = deferred<ReturnType<typeof fixture>>(); mocks.request.mockReturnValueOnce(reading.promise); const first = render(<ProfileEditor />); const signal = mocks.request.mock.calls[0]![1].signal as AbortSignal; first.unmount(); expect(signal.aborted).toBe(true); await act(async () => reading.resolve(fixture()));
    const changed = vi.fn(); window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changed);
    const view = render(<ProfileEditor />); await screen.findByRole("heading", { name: "Edit your profile." }); dirty(); const saving = deferred<ReturnType<typeof fixture>>(); mocks.request.mockReturnValueOnce(saving.promise); save(); const saveSignal = mocks.request.mock.calls.at(-1)![1].signal as AbortSignal; view.unmount(); expect(saveSignal.aborted).toBe(true); await act(async () => saving.resolve(fixture()));
    expect(changed).not.toHaveBeenCalled(); expect(mocks.router.push).not.toHaveBeenCalled(); window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changed);
  });
});

async function loadFailure() { render(<ProfileEditor />); expect((await screen.findByRole("alert")).textContent).toContain("complete profile could not be loaded safely"); }
