// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { PublicProfile, parseVisibleProfile } from "@/components/nexus/public-profile";
import { NexusApiError } from "@/components/nexus/api-client";

const viewer = { isSelf: false, connectionStatus: "NONE", requestId: null as string | null, conversationId: null as string | null, canRequest: true };
function user(id = "member-one") {
  return { id, profile: { firstName: "Asha", lastName: id === "member-two" ? "Iyer" : "Rao", headline: "Product engineer", bio: "Building practical learning tools with teachers.", avatarUrl: "/api/uploads/avatar-one", city: "Bengaluru", country: "India", languages: ["English", "Tamil"], currentBuilding: "An accessible learning platform" }, viewer: { ...viewer },
    goals: [{ goal: { name: "Launch a useful product" }, description: "Test with real educators." }], skills: [{ skill: { name: "TypeScript" } }], interests: [{ interest: { name: "Education" } }], needs: [{ need: { name: "Classroom research" } }], offers: [{ offer: { name: "Infrastructure review" } }],
    projects: [{ role: "Engineer", project: { id: "project-one", title: "Learning studio", description: "Tools teachers can adapt for their classrooms." } }], journeys: [{ id: "journey-one", title: "Building with teachers", description: "Sharing progress from our classroom research." }], reputation: [{ category: "ENGINEERING", score: 78, signalCount: 3 }, { category: "COMMUNITY", score: 50, signalCount: 0 }] };
}
const pending = () => ({ ...user(), viewer: { ...viewer, canRequest: false, connectionStatus: "PENDING_SENT", requestId: "request-one" } });
const confirmed = { request: { id: "request-one", receiverId: "member-one", senderId: "viewer-one", status: "PENDING", relationshipType: "COLLABORATION" } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((accept) => { resolve = accept; }); return { promise, resolve }; }
async function openRequest() {
  fireEvent.click(await screen.findByRole("button", { name: "Connect with context" }));
  fireEvent.change(screen.getByLabelText("Why would you like to meet?"), { target: { value: "I can help with infrastructure while we explore classroom workflows." } });
  return screen.getByRole("dialog", { name: "Connect with Asha Rao" });
}

describe("compact member profile", () => {
  beforeEach(() => vi.resetAllMocks()); afterEach(cleanup);

  it("renders the actual avatar, project titles and authorized Journey links without fake badges", async () => {
    mocks.request.mockResolvedValue({ user: user() }); const view = render(<PublicProfile userId="member-one" />);
    await screen.findByRole("heading", { level: 1, name: "Asha Rao" });
    expect(view.container.querySelector(".public-profile-hero img")?.getAttribute("src")).toBe("/api/uploads/avatar-one");
    expect(screen.getByRole("heading", { name: "Learning studio" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Building with teachers" }).getAttribute("href")).toBe("/journeys/journey-one");
    expect(screen.getByText("78")).toBeDefined(); expect(screen.queryByText("50")).toBeNull();
    expect(screen.queryByText("Visible profile")).toBeNull(); expect(screen.queryByText("Verified")).toBeNull();
  });

  it("respects hidden identity fields without combining missing names with fabricated identity", async () => {
    const item = user(); mocks.request.mockResolvedValue({ user: { ...item, profile: { ...item.profile, firstName: null, lastName: null, avatarUrl: null, city: null, country: null, languages: [] } } });
    const view = render(<PublicProfile userId="member-one" />); await screen.findByRole("heading", { name: "Kinlume member" });
    expect(view.container.querySelector(".public-profile-hero img")).toBeNull(); expect(screen.queryByText("Bengaluru, India")).toBeNull();
    expect(parseVisibleProfile({ user: { ...item, profile: { ...item.profile, firstName: "Asha", lastName: null } } })?.name).toBe("Asha");
  });

  it("falls back from failed photos and rejects unsafe photo URLs", async () => {
    mocks.request.mockResolvedValue({ user: user() }); const view = render(<PublicProfile userId="member-one" />); await screen.findByRole("heading", { name: "Asha Rao" });
    const photo = view.container.querySelector(".public-profile-hero img"); expect(photo).not.toBeNull(); fireEvent.error(photo!);
    expect(view.container.querySelector(".public-profile-hero img")).toBeNull(); expect(screen.getByRole("img", { name: "Asha Rao's avatar" })).toBeDefined();
    expect(parseVisibleProfile({ user: { ...user(), profile: { ...user().profile, avatarUrl: "javascript:alert(1)" } } })?.avatarUrl).toBeUndefined();
  });

  it("expands full biography and skills without permanently hiding content", async () => {
    mocks.request.mockResolvedValue({ user: { ...user(), profile: { ...user().profile, bio: "Useful context. ".repeat(40) }, skills: Array.from({ length: 10 }, (_, index) => ({ skill: { name: `Skill ${index}` } })) } });
    render(<PublicProfile userId="member-one" />); await screen.findByRole("heading", { name: "Asha Rao" });
    const about = screen.getByRole("button", { name: "Show more about" }); expect(about.getAttribute("aria-expanded")).toBe("false"); fireEvent.click(about);
    expect(screen.getByRole("button", { name: "Show less about" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("Skill 9")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "Show all 10 skills" })); expect(screen.getByText("Skill 9")).toBeDefined();
  });

  it.each([
    ["PENDING_SENT", "Request sent", "button"],
    ["PENDING_RECEIVED", "Review request", "link"],
    ["CONNECTED", "View connections", "link"],
  ])("uses persisted %s connection state", async (connectionStatus, name, role) => {
    mocks.request.mockResolvedValue({ user: { ...user(), viewer: { ...viewer, canRequest: false, connectionStatus, requestId: "request-one" } } });
    render(<PublicProfile userId="member-one" />); await screen.findByRole(role, { name });
    expect(screen.queryByRole("button", { name: "Connect with context" })).toBeNull();
  });

  it("links to the actual authorized conversation", async () => {
    mocks.request.mockResolvedValue({ user: { ...user(), viewer: { ...viewer, canRequest: false, connectionStatus: "CONNECTED", conversationId: "conversation/one" } } }); render(<PublicProfile userId="member-one" />);
    expect((await screen.findByRole("link", { name: "Message" })).getAttribute("href")).toBe("/messages?conversation=conversation%2Fone");
  });

  it("does not offer self-connections, own-content reports or disabled requests", async () => {
    mocks.request.mockResolvedValueOnce({ user: { ...user(), viewer: { ...viewer, isSelf: true, canRequest: false } } }).mockResolvedValueOnce({ user: { ...user("member-two"), viewer: { ...viewer, canRequest: false } } });
    const view = render(<PublicProfile userId="member-one" />); await screen.findByRole("link", { name: "View your profile" });
    expect(screen.queryByRole("link", { name: "Report" })).toBeNull(); expect(screen.queryByRole("button", { name: "Connect with context" })).toBeNull();
    view.rerender(<PublicProfile userId="member-two" />); await screen.findByText("Connection requests are not available");
    expect(screen.queryByRole("button", { name: "Connect with context" })).toBeNull();
  });

  it("fails closed when viewer context is missing and retries malformed profile responses", async () => {
    mocks.request.mockResolvedValueOnce({ user: { ...user(), projects: [{ project: { name: "Incorrect field" } }] } }).mockResolvedValueOnce({ user: { ...user(), viewer: undefined } });
    render(<PublicProfile userId="member-one" />); await screen.findByRole("button", { name: "Retry profile" }); fireEvent.click(screen.getByRole("button", { name: "Retry profile" }));
    await screen.findByRole("heading", { name: "Asha Rao" }); expect(screen.queryByRole("button", { name: "Connect with context" })).toBeNull(); expect(screen.getByRole("link", { name: "View connections" })).toBeDefined();
  });

  it("opens a focus-safe dialog, closes with Escape and restores the trigger", async () => {
    mocks.request.mockResolvedValue({ user: user() }); render(<PublicProfile userId="member-one" />);
    const trigger = await screen.findByRole("button", { name: "Connect with context" }); trigger.focus(); fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByLabelText("Relationship type")); fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(trigger);
  });

  it("prevents duplicate submissions and shows sent only after matching pending confirmation", async () => {
    const submit = deferred<unknown>(); mocks.request.mockResolvedValueOnce({ user: user() }).mockReturnValueOnce(submit.promise).mockResolvedValueOnce({ user: pending() });
    render(<PublicProfile userId="member-one" />); const dialog = await openRequest(); const form = dialog.querySelector("form")!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); }); expect(mocks.request.mock.calls.filter(([url]) => url === "/api/connections")).toHaveLength(1);
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body)).toMatchObject({ receiverId: "member-one", relationshipType: "COLLABORATION" });
    fireEvent.keyDown(document, { key: "Escape" }); expect(screen.getByRole("dialog")).toBeDefined();
    await act(async () => submit.resolve(confirmed)); await screen.findByRole("button", { name: "Request sent" }); expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Asha Rao" })));
  });

  it.each([{}, { request: { ...confirmed.request, receiverId: "other" } }, { request: { ...confirmed.request, status: "ACCEPTED" } }])("preserves the draft for malformed or unrelated request confirmation", async (response) => {
    mocks.request.mockResolvedValueOnce({ user: user() }).mockResolvedValueOnce(response);
    render(<PublicProfile userId="member-one" />); const dialog = await openRequest(); fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    await screen.findByRole("alert"); expect(screen.getByRole("dialog")).toBeDefined(); expect((screen.getByLabelText("Why would you like to meet?") as HTMLTextAreaElement).value).toContain("infrastructure");
    expect(screen.queryByRole("button", { name: "Request sent" })).toBeNull(); expect(screen.getByRole("button", { name: "Send request" }).hasAttribute("disabled")).toBe(false);
  });

  it("refreshes an incoming request conflict rather than claiming a second request was sent", async () => {
    mocks.request.mockResolvedValueOnce({ user: user() }).mockRejectedValueOnce(new NexusApiError("You have an incoming request.", 409, "CONFLICT")).mockResolvedValueOnce({ user: { ...user(), viewer: { ...viewer, connectionStatus: "PENDING_RECEIVED", requestId: "incoming", canRequest: false } } });
    render(<PublicProfile userId="member-one" />); const dialog = await openRequest(); fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    await screen.findByRole("link", { name: "Review request" }); expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByRole("button", { name: "Request sent" })).toBeNull();
  });

  it("clears profile and draft after explicit request access loss", async () => {
    mocks.request.mockResolvedValueOnce({ user: user() }).mockRejectedValueOnce(new NexusApiError("Member unavailable", 403, "FORBIDDEN"));
    render(<PublicProfile userId="member-one" />); const dialog = await openRequest(); fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    await screen.findByRole("button", { name: "Retry profile" }); expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull(); expect(screen.queryByRole("dialog")).toBeNull(); expect(screen.queryByText("TypeScript")).toBeNull();
  });

  it("aborts old reads when the route changes and rejects a late response", async () => {
    const first = deferred<unknown>(); mocks.request.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ user: user("member-two") });
    const view = render(<PublicProfile userId="member-one" />); const oldSignal = (mocks.request.mock.calls[0]![1] as RequestInit).signal;
    view.rerender(<PublicProfile userId="member-two" />); await screen.findByRole("heading", { name: "Asha Iyer" }); expect(oldSignal?.aborted).toBe(true);
    await act(async () => first.resolve({ user: user() })); expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull();
  });

  it("aborts a pending connection mutation on route change", async () => {
    const submit = deferred<unknown>(); mocks.request.mockResolvedValueOnce({ user: user() }).mockReturnValueOnce(submit.promise).mockResolvedValueOnce({ user: user("member-two") });
    const view = render(<PublicProfile userId="member-one" />); const dialog = await openRequest(); fireEvent.click(within(dialog).getByRole("button", { name: "Send request" })); const signal = (mocks.request.mock.calls[1]![1] as RequestInit).signal;
    view.rerender(<PublicProfile userId="member-two" />); await screen.findByRole("heading", { name: "Asha Iyer" }); expect(signal?.aborted).toBe(true);
    await act(async () => submit.resolve(confirmed)); expect(screen.queryByText(/Connection request sent/)).toBeNull(); expect(screen.queryByRole("button", { name: "Request sent" })).toBeNull();
  });

  it("clears stale profile and ignores pending copy feedback after a denied refresh", async () => {
    const copy = deferred<void>(); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockReturnValue(copy.promise) } });
    mocks.request.mockResolvedValueOnce({ user: user() }).mockRejectedValueOnce(new NexusApiError("Profile unavailable", 404, "NOT_FOUND"));
    render(<PublicProfile userId="member-one" />); fireEvent.click(await screen.findByRole("button", { name: "Copy profile link" })); fireEvent.click(screen.getByRole("button", { name: "Refresh profile" }));
    await screen.findByRole("button", { name: "Retry profile" }); await act(async () => copy.resolve());
    expect(screen.queryByRole("heading", { name: "Asha Rao" })).toBeNull(); expect(screen.queryByText(/Profile link copied/)).toBeNull();
  });

  it("offers a copyable profile link when the clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); mocks.request.mockResolvedValue({ user: user() }); render(<PublicProfile userId="member-one" />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy profile link" })); const link = await screen.findByLabelText("Profile link") as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/profile/member-one`); expect(link.readOnly).toBe(true);
  });
});
