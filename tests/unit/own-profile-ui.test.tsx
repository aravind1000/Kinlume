// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), params: new URLSearchParams() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.params }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
import { ProfileExperience } from "@/components/nexus/profile-experience";
import { NexusApiError } from "@/components/nexus/api-client";
import { NEXION_PROFILE_CHANGED_EVENT } from "@/components/nexus/profile-events";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }
const fixture = () => ({ user: {
  id: "profile-owner", email: "owner@nexus.test", role: "USER", status: "ACTIVE", planCode: "FREE", discoverable: true, discoveryMode: "VISIBLE",
  profile: { firstName: "Asha", lastName: "Rao", avatarUrl: "/api/media/real-photo", headline: "React engineer building accessible learning tools", bio: "Private planning context that I can see on my own profile.", city: "Bengaluru", country: "India", languages: ["English", "Kannada"], currentFocus: "Find a design collaborator", currentBuilding: "Classroom prototype", currentLearning: "Product research", currentExploring: "Learning communities" },
  preference: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", messagingPermission: "REQUESTS", anonymousIntroductions: true },
  profilePrivacy: [{ field: "bio", visibility: "PRIVATE" }, { field: "currentFocus", visibility: "PUBLIC" }],
  goals: [{ goal: { id: "goal-one", name: "Launch a useful classroom tool" }, visibility: "CONNECTIONS_ONLY", status: "ACTIVE" }],
  skills: [{ skill: { id: "react", name: "React" }, visibility: "PUBLIC", proficiency: "ADVANCED" }],
  interests: [{ interest: { id: "learning", name: "Learning design" }, visibility: "PUBLIC" }],
  needs: [{ need: { id: "need-one", name: "Product design advice" }, visibility: "PUBLIC", status: "ACTIVE" }],
  offers: [{ offer: { id: "offer-one", name: "React architecture review" }, visibility: "PUBLIC", status: "ACTIVE" }],
  projects: [{ project: { id: "project-one", title: "Classroom prototype", description: "A small accessible product." }, visibility: "PUBLIC" }],
  journeys: [], reputation: [],
} });

describe("own profile workspace", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.params = new URLSearchParams(); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("renders the real identity, photo, graph and private owner context without fabricated reputation", async () => {
    mocks.request.mockResolvedValue(fixture()); render(<ProfileExperience />);
    await screen.findByRole("heading", { name: "Asha Rao", level: 1 });
    expect(screen.getByRole("link", { name: "Edit profile" }).getAttribute("href")).toBe("/profile/edit");
    expect(screen.getByRole("img", { name: "Asha Rao's avatar" }).querySelector("img")?.getAttribute("src")).toBe("/api/media/real-photo");
    expect(screen.getByText(fixture().user.profile.bio)).toBeDefined();
    for (const title of ["Current focus", "Goals", "Skills", "Can help with", "Looking for", "Interests", "Projects", "Journeys"]) expect(within(screen.getByRole("region", { name: title })).getByRole("heading", { name: new RegExp(`^${title}`) })).toBeDefined();
    expect(screen.getByText("React")).toBeDefined();
    expect(screen.queryByText("Profile active")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("opens the About editor for biography actions and the empty-profile checklist", async () => {
    const payload = fixture(); payload.user.profile.bio = "";
    mocks.request.mockResolvedValue(payload); render(<ProfileExperience />);
    await screen.findByRole("heading", { name: "Asha Rao" });
    for (const name of ["Edit about", "Add an introduction", "Tell your story"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("/profile/edit#about");
    }
  });

  it("falls back to initials when the saved photo fails and uses a newly saved image URL", async () => {
    const changed = fixture(); changed.user.profile.avatarUrl = "/api/media/new-photo";
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(changed); render(<ProfileExperience />);
    const avatar = await screen.findByRole("img", { name: "Asha Rao's avatar" });
    const photo = avatar.querySelector("img"); expect(photo).not.toBeNull();
    fireEvent.error(photo!);
    expect(avatar.querySelector("img")).toBeNull(); expect(avatar.textContent).toBe("AR");
    act(() => { window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); });
    await waitFor(() => expect(screen.getByRole("img", { name: "Asha Rao's avatar" }).querySelector("img")?.getAttribute("src")).toBe("/api/media/new-photo"));
  });

  it("only presents reputation scores backed by actual recorded signals", async () => {
    const payload = fixture();
    mocks.request.mockResolvedValue({ user: { ...payload.user, reputation: [
      { category: "ENGINEERING", score: 50, signalCount: 0 },
      { category: "MENTORING", score: 72, signalCount: 3 },
    ] } });
    render(<ProfileExperience />); await screen.findByRole("heading", { name: "Asha Rao" });
    expect(screen.queryByRole("progressbar", { name: "Engineering reputation" })).toBeNull();
    expect(screen.getByRole("progressbar", { name: "Mentoring reputation" }).getAttribute("value")).toBe("72");
    expect(screen.getByText("3 recorded signals")).toBeDefined(); expect(screen.queryByText("0 recorded signals")).toBeNull();
  });

  it("shows the honest reputation empty state when all stored categories have no signals", async () => {
    mocks.request.mockResolvedValue({ user: { ...fixture().user, reputation: [{ category: "ENGINEERING", score: 50, signalCount: 0 }] } });
    render(<ProfileExperience />); await screen.findByRole("heading", { name: "Asha Rao" });
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("No reputation signals yet. They appear after useful connections and contributions.")).toBeDefined();
  });

  it("preserves the real project when optional legacy graph arrays are absent", async () => {
    const user = fixture().user;
    mocks.request.mockResolvedValue({ user: { id: user.id, profile: user.profile, projects: user.projects } });
    render(<ProfileExperience />); await screen.findByRole("heading", { name: "Asha Rao" });
    const projects = screen.getByRole("region", { name: "Projects" });
    expect(within(projects).getByText("Classroom prototype")).toBeDefined();
  });

  it.each([{ user: null }, { user: { ...fixture().user, skills: "not-an-array" } }, { user: { ...fixture().user, profile: { firstName: null, lastName: "Rao" } } }])("fails closed on malformed identity or supplied graph data: %j", async (payload) => {
    mocks.request.mockResolvedValue(payload); render(<ProfileExperience />);
    await screen.findByRole("button", { name: /try again|retry/i });
    expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit profile" })).toBeNull();
  });

  it("retries a failed profile read instead of presenting made-up defaults", async () => {
    mocks.request.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(fixture()); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: /try again|retry/i }));
    await screen.findByRole("heading", { name: "Asha Rao" }); expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request.mock.calls.every(([path]) => path === "/api/me")).toBe(true);
  });

  it("opens the existing edit-focus deep link with saved values", async () => {
    mocks.params = new URLSearchParams("edit=focus"); mocks.request.mockResolvedValue(fixture()); render(<ProfileExperience />);
    const dialog = await screen.findByRole("dialog", { name: "Edit profile focus" });
    expect((within(dialog).getByRole("textbox", { name: "Headline" }) as HTMLInputElement).value).toBe(fixture().user.profile.headline);
    expect((within(dialog).getByRole("textbox", { name: "Current focus" }) as HTMLTextAreaElement).value).toBe(fixture().user.profile.currentFocus);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" })); expect(screen.queryByRole("dialog")).toBeNull(); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("saves focused edits once and updates from the confirmed response", async () => {
    const pending = deferred<unknown>(); const changed = fixture(); changed.user.profile.currentFocus = "Ship an accessible classroom prototype";
    mocks.request.mockResolvedValueOnce(fixture()).mockReturnValueOnce(pending.promise);
    const changedEvent = vi.fn(); window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent);
    try {
      render(<ProfileExperience />); fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
      const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: changed.user.profile.currentFocus } });
      const form = within(dialog).getByRole("button", { name: "Save changes" }).closest("form")!;
      act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request).toHaveBeenCalledTimes(2);
      expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toMatchObject({ currentFocus: changed.user.profile.currentFocus });
      expect(changedEvent).not.toHaveBeenCalled();
      await act(async () => pending.resolve(changed));
      expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.getByText(changed.user.profile.currentFocus)).toBeDefined();
      expect(changedEvent).toHaveBeenCalledOnce(); expect(changedEvent.mock.calls[0]![0].detail).toBeUndefined();
    } finally { window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent); }
  });

  it("keeps the draft when saving fails without claiming the profile was changed", async () => {
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("The current focus needs review.", 422, "VALIDATION_ERROR"));
    render(<ProfileExperience />); fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
    const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: "My unsaved focus" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("The current focus needs review.");
    expect((within(dialog).getByRole("textbox", { name: "Current focus" }) as HTMLTextAreaElement).value).toBe("My unsaved focus");
    expect(screen.getByText(fixture().user.profile.currentFocus)).toBeDefined();
  });

  it("rejects a save response for another profile and does not replace the current identity", async () => {
    const wrongUser = fixture(); wrongUser.user.id = "different-owner"; wrongUser.user.profile.firstName = "Unexpected";
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(wrongUser); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
    const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: "A meaningful change" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" })); await within(dialog).findByRole("alert");
    expect(screen.getByRole("heading", { name: "Asha Rao" })).toBeDefined(); expect(screen.queryByRole("heading", { name: "Unexpected Rao" })).toBeNull();
  });

  it("aborts pending profile reads on unmount and ignores their later completion", async () => {
    const pending = deferred<unknown>(); mocks.request.mockReturnValueOnce(pending.promise); const view = render(<ProfileExperience />);
    const signal = (mocks.request.mock.calls[0]![1] as RequestInit).signal; view.unmount(); expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(fixture())); expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull();
  });

  it("copies only the canonical profile URL, not private owner context", async () => {
    const copy = vi.fn().mockResolvedValue(undefined); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    mocks.request.mockResolvedValue(fixture()); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy profile link" }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(`${window.location.origin}/profile/profile-owner`));
    expect(copy.mock.calls[0]![0]).not.toContain(fixture().user.profile.bio);
  });

  it("offers a real canonical link when clipboard permission is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("Clipboard denied")) } });
    mocks.request.mockResolvedValue(fixture()); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy profile link" }));
    expect((await screen.findByRole("link", { name: "Open profile link" })).getAttribute("href")).toBe("/profile/profile-owner");
    expect(screen.getByRole("status").textContent).toContain("Copy is unavailable");
  });

  it("ignores a stale initial read after an identity invalidation starts a newer read", async () => {
    const pending = deferred<unknown>(); const changed = fixture(); changed.user.profile.firstName = "Updated";
    mocks.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(changed); render(<ProfileExperience />);
    const oldSignal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    act(() => { window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); });
    await screen.findByRole("heading", { name: "Updated Rao" }); expect(oldSignal?.aborted).toBe(true);
    await act(async () => pending.resolve(fixture()));
    expect(screen.getByRole("heading", { name: "Updated Rao" })).toBeDefined(); expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull();
  });

  it("ignores a delayed clipboard confirmation after a refresh loses access", async () => {
    const copying = deferred<void>(); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockReturnValue(copying.promise) } });
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("Session expired", 401, "UNAUTHORIZED")); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy profile link" }));
    act(() => { window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); });
    await screen.findByRole("button", { name: "Try again" }); await act(async () => copying.resolve(undefined));
    expect(screen.queryByText(/Profile link copied/)).toBeNull(); expect(screen.queryByText(fixture().user.profile.bio)).toBeNull();
  });

  it("expands all saved graph entries without inventing counts or making another request", async () => {
    const payload = fixture(); payload.user.goals = Array.from({ length: 6 }, (_, index) => ({ goal: { id: `goal-${index}`, name: `Real objective ${index + 1}` }, visibility: "PRIVATE", status: "ACTIVE" }));
    mocks.request.mockResolvedValue(payload); render(<ProfileExperience />);
    const goals = await screen.findByRole("region", { name: "Goals" });
    expect(within(goals).getAllByRole("heading", { level: 3 })).toHaveLength(4);
    fireEvent.click(within(goals).getByRole("button", { name: "Show all 6 goals" }));
    expect(within(goals).getAllByRole("heading", { level: 3 })).toHaveLength(6);
    expect(within(goals).getByText("Real objective 6")).toBeDefined();
    fireEvent.click(within(goals).getByRole("button", { name: "Show fewer goals" }));
    expect(within(goals).getAllByRole("heading", { level: 3 })).toHaveLength(4); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("exposes the full saved bio only when the owner expands its compact preview", async () => {
    const payload = fixture(); payload.user.profile.bio = "Useful context about my current work. ".repeat(12) + "Last private sentence.";
    mocks.request.mockResolvedValue(payload); render(<ProfileExperience />);
    const about = await screen.findByRole("region", { name: "About" });
    expect(within(about).queryByText(payload.user.profile.bio)).toBeNull();
    fireEvent.click(within(about).getByRole("button", { name: "Read more" }));
    expect(within(about).getByText(payload.user.profile.bio)).toBeDefined();
    fireEvent.click(within(about).getByRole("button", { name: "Show less" }));
    expect(within(about).queryByText(payload.user.profile.bio)).toBeNull(); expect(mocks.request).toHaveBeenCalledOnce();
  });

  it("keeps a newline-heavy biography compact and exposes every line on expansion", async () => {
    const payload = fixture(); payload.user.profile.bio = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join("\n");
    mocks.request.mockResolvedValue(payload); render(<ProfileExperience />);
    const about = await screen.findByRole("region", { name: "About" });
    const expand = within(about).getByRole("button", { name: "Read more" });
    const text = document.getElementById(expand.getAttribute("aria-controls")!);
    expect(text?.textContent).toBe("Line 1\nLine 2\nLine 3\nLine 4…");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(text?.textContent).toBe(payload.user.profile.bio);
    const collapse = within(about).getByRole("button", { name: "Show less" });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(collapse); expect(text?.textContent).toBe("Line 1\nLine 2\nLine 3\nLine 4…");
  });

  it("refreshes authorized owner data when the identity invalidation event arrives", async () => {
    const changed = fixture(); changed.user.profile.headline = "A newly saved headline";
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(changed); render(<ProfileExperience />);
    await screen.findByRole("heading", { name: "Asha Rao" });
    act(() => { window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); });
    await screen.findByText(changed.user.profile.headline);
    expect(screen.queryByText(fixture().user.profile.headline)).toBeNull(); expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("keeps an unsaved focus draft intact during invalidation and reloads the queued change on cancel", async () => {
    const changed = fixture(); changed.user.profile.currentFocus = "Focus saved from another profile editor";
    mocks.request.mockResolvedValueOnce(fixture()).mockResolvedValueOnce(changed); render(<ProfileExperience />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
    const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: "My unsaved in-progress focus" } });
    act(() => { window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); });
    expect(screen.getByRole("dialog", { name: "Edit profile focus" })).toBe(dialog);
    expect((within(dialog).getByRole("textbox", { name: "Current focus" }) as HTMLTextAreaElement).value).toBe("My unsaved in-progress focus");
    expect(mocks.request).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await screen.findByText(changed.user.profile.currentFocus); expect(screen.queryByRole("dialog")).toBeNull(); expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404])("removes private owner context when saving explicitly loses access with HTTP %i", async (status) => {
    mocks.request.mockResolvedValueOnce(fixture()).mockRejectedValueOnce(new NexusApiError("Your profile is no longer accessible.", status, "ACCESS_LOST"));
    render(<ProfileExperience />); fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
    const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: "A meaningful change" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByText(fixture().user.profile.bio)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull();
  });

  it("aborts a pending focus save and ignores confirmation after the profile unmounts", async () => {
    const pending = deferred<unknown>(); mocks.request.mockResolvedValueOnce(fixture()).mockReturnValueOnce(pending.promise);
    const changedEvent = vi.fn(); window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent);
    try {
      const view = render(<ProfileExperience />); fireEvent.click(await screen.findByRole("button", { name: "Edit focus" }));
      const dialog = screen.getByRole("dialog", { name: "Edit profile focus" });
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Current focus" }), { target: { value: "A meaningful change" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
      const signal = (mocks.request.mock.calls[1]![1] as RequestInit).signal; view.unmount(); expect(signal?.aborted).toBe(true);
      await act(async () => pending.resolve(fixture())); expect(changedEvent).not.toHaveBeenCalled();
    } finally { window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changedEvent); }
  });
});
