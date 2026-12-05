// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), push: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
import { CircleDetail } from "@/components/nexus/circle-discussions";
import { NexusApiError } from "@/components/nexus/api-client";

type Membership = { status: string; role: string; invitedAt?: string | null } | null;
function community(overrides: { id?: string; name?: string; preview?: boolean; visibility?: string; viewerMembership?: Membership } = {}) {
  return {
    id: "builders", name: "Practical Builders", description: "Engineers sharing practical product lessons and helpful reviews.", rules: "Protect private context. Give constructive feedback.",
    category: "Engineering", visibility: "PUBLIC", memberCount: 2, tags: ["Engineering", "Mentoring"], preview: false,
    viewerMembership: { role: "MEMBER", status: "ACTIVE" } as Membership,
    members: [
      { id: "membership-one", role: "OWNER", status: "ACTIVE", user: { id: "owner", profile: { firstName: "Asha", lastName: "Rao", headline: "Product engineering", avatarUrl: null } } },
      { id: "membership-two", role: "MEMBER", status: "ACTIVE", user: { id: "private-member", profile: { firstName: null, lastName: null, headline: null, avatarUrl: null } } },
    ],
    ...overrides,
  };
}

function post(id = "discussion-one") {
  return { id, title: "Reviewing useful onboarding", sanitizedBody: "Which onboarding step should we improve first?", type: "DISCUSSION", createdAt: "2026-09-28T09:30:00.000Z", author: { id: "owner", profile: { firstName: "Asha", lastName: "Rao", avatarUrl: null, headline: "Product engineering" } }, _count: { comments: 0 } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function stubCircle(value = community()) {
  mocks.request.mockImplementation(async (url: string) => {
    if (url === `/api/circles/${value.id}`) return { circle: value };
    if (url === `/api/circles/${value.id}/posts?limit=50`) return { posts: [post()] };
    if (url === `/api/circles/${value.id}/members`) return { members: [] };
    throw new Error(`Unexpected request: ${url}`);
  });
}

async function ready(name = "Practical Builders") {
  await screen.findByRole("heading", { name, level: 1 });
}

describe("compact Circle interior", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("loads the direct Circle and shows discussions without mounting owner controls", async () => {
    stubCircle();
    const { container } = render(<CircleDetail circleId="builders" />);
    await ready();
    expect(container.querySelector(".circle-detail-page")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Discussions" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Discussions" })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Manage" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start discussion" })).toBeDefined();
    expect(screen.getByText("Which onboarding step should we improve first?", { exact: true })).toBeDefined();
    expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles/builders/members" || url.startsWith("/api/circles?"))).toBe(false);
  });

  it("supports keyboard tab selection and keeps tabpanel labels connected", async () => {
    stubCircle();
    render(<CircleDetail circleId="builders" />);
    await ready();
    const discussion = screen.getByRole("tab", { name: "Discussions" });
    for (const tab of screen.getAllByRole("tab")) {
      expect(document.getElementById(tab.getAttribute("aria-controls")!)).not.toBeNull();
    }
    expect(screen.getByRole("tabpanel", { name: "Discussions" }).getAttribute("tabindex")).toBe("0");
    discussion.focus();
    fireEvent.keyDown(discussion, { key: "ArrowRight" });
    const about = screen.getByRole("tab", { name: "About" });
    expect(document.activeElement).toBe(about);
    expect(about.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "About" }).getAttribute("id")).toBe(about.getAttribute("aria-controls"));
    expect(screen.getByText("Protect private context. Give constructive feedback.", { exact: true })).toBeDefined();
    fireEvent.keyDown(about, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Members" }));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(discussion);
    expect(discussion.getAttribute("aria-selected")).toBe("true");
  });

  it("uses the privacy-projected member directory rather than the owner-only endpoint", async () => {
    stubCircle();
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("tab", { name: "Members" }));
    const directory = screen.getByRole("tabpanel", { name: "Members" });
    expect(within(directory).getByRole("link", { name: "Asha Rao" }).getAttribute("href")).toBe("/profile/owner");
    expect(within(directory).getByText("Product engineering", { exact: true })).toBeDefined();
    expect(within(directory).queryByText("private-member", { exact: true })).toBeNull();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/members"))).toBe(false);
  });

  it("defers the owner management endpoint until the Manage tab is selected", async () => {
    stubCircle(community({ viewerMembership: { role: "OWNER", status: "ACTIVE" } }));
    render(<CircleDetail circleId="builders" />);
    await ready();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/members"))).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "Manage" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url === "/api/circles/builders/members")).toBe(true));
    expect(screen.getByRole("textbox", { name: "Member email or user ID" })).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(screen.queryByRole("button", { name: "Leave Circle" })).toBeNull();
  });

  it("keeps pending invitation previews private until explicit acceptance", async () => {
    const invited = community({ visibility: "INVITE_ONLY", preview: true, viewerMembership: { role: "MEMBER", status: "PENDING", invitedAt: "2026-09-28T09:30:00.000Z" } });
    let accepted = false;
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.endsWith("/invitation") && options?.method === "POST") { accepted = true; return { member: { status: "ACTIVE" } }; }
      if (url === "/api/circles/builders") return { circle: accepted ? community({ visibility: "INVITE_ONLY" }) : { ...invited, members: [], memberCount: 0, tags: [] } };
      if (url.endsWith("/posts?limit=50")) return { posts: [post()] };
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    expect(screen.getByText(invited.rules, { exact: true })).toBeDefined();
    expect(screen.queryByRole("tab", { name: "Members" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/posts?limit=50"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
    await screen.findByRole("button", { name: "Start discussion" });
    expect(mocks.request.mock.calls.some(([url, options]) => url === "/api/circles/builders/invitation" && options?.method === "POST" && JSON.parse(options.body as string).accept === true)).toBe(true);
    expect(screen.getByText(post().sanitizedBody, { exact: true })).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Discussions" })));
  });

  it("declines invitations through the server without fetching private posts", async () => {
    const invited = community({ visibility: "INVITE_ONLY", preview: true, viewerMembership: { role: "MEMBER", status: "PENDING", invitedAt: "2026-09-28T09:30:00.000Z" } });
    mocks.request.mockImplementation(async (url: string) => url.endsWith("/invitation") ? { member: { status: "LEFT" } } : { circle: { ...invited, members: [], memberCount: 0, tags: [] } });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Decline invitation" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/circles"));
    expect(mocks.request.mock.calls.some(([url, options]) => url.endsWith("/invitation") && JSON.parse(options.body as string).accept === false)).toBe(true);
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/posts?limit=50"))).toBe(false);
  });

  it("describes public invitation access accurately without implying private discussions", async () => {
    stubCircle(community({ viewerMembership: { role: "MEMBER", status: "PENDING", invitedAt: "2026-09-28T09:30:00.000Z" } }));
    render(<CircleDetail circleId="builders" />);
    await ready();
    expect(screen.getByText("Review the community rules before joining. Public discussions are available to read.")).toBeDefined();
    expect(screen.queryByText(/Discussions remain private until you accept/)).toBeNull();
    expect(screen.getByText(post().sanitizedBody, { exact: true })).toBeDefined();
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
  });

  it("requires an explicit leave confirmation and does not mutate on cancel", async () => {
    stubCircle();
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    const trigger = screen.getByRole("button", { name: "Leave Circle" });
    trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.request.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("restores keyboard focus to Discussions only after a published discussion reloads", async () => {
    const reloading = deferred<unknown>();
    let published = false;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith("/posts") && options?.method === "POST") { published = true; return Promise.resolve({ post: { id: "new-discussion" } }); }
      if (url === "/api/circles/builders") return published ? reloading.promise : Promise.resolve({ circle: community() });
      if (url.endsWith("/posts?limit=50")) return Promise.resolve({ posts: published ? [post("new-discussion")] : [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    const trigger = screen.getByRole("button", { name: "Start discussion" });
    trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Start a discussion" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Discussion" }), { target: { value: "How should we validate a useful onboarding flow?" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
    await screen.findByText("Loading Circle…");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Discussions" })).toBeNull();
    await act(async () => reloading.resolve({ circle: community() }));
    const discussion = await screen.findByRole("tab", { name: "Discussions" });
    await waitFor(() => expect(document.activeElement).toBe(discussion));
    expect(discussion.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(post().sanitizedBody, { exact: true })).toBeDefined();
  });

  it("restores focus to Discussions after leaving a public Circle and refreshing access", async () => {
    const reloading = deferred<unknown>();
    let left = false;
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith("/join") && options?.method === "DELETE") { left = true; return Promise.resolve({ member: { status: "LEFT" } }); }
      if (url === "/api/circles/builders") return left ? reloading.promise : Promise.resolve({ circle: community() });
      if (url.endsWith("/posts?limit=50")) return Promise.resolve({ posts: [post()] });
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    const trigger = screen.getByRole("button", { name: "Leave Circle" });
    trigger.focus(); fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm leave Circle" }));
    await screen.findByText("Loading Circle…");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => reloading.resolve({ circle: community({ viewerMembership: { status: "LEFT", role: "MEMBER" } }) }));
    const discussion = await screen.findByRole("tab", { name: "Discussions" });
    await waitFor(() => expect(document.activeElement).toBe(discussion));
    expect(discussion.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Join Circle" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
  });

  it("opens a keyboard-safe discussion dialog and preserves a failed draft", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.endsWith("/posts?limit=50")) return { posts: [] };
      if (url.endsWith("/posts") && options?.method === "POST") throw new NexusApiError("We could not publish your discussion. Try again.", 503, "SERVICE_UNAVAILABLE");
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Start discussion" }));
    const dialog = screen.getByRole("dialog", { name: "Start a discussion" });
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: "Title (optional)" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Discussion" }), { target: { value: "How can we improve onboarding for new contributors?" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("We could not publish your discussion. Try again.");
    expect((within(dialog).getByRole("textbox", { name: "Discussion" }) as HTMLTextAreaElement).value).toBe("How can we improve onboarding for new contributors?");
    expect(within(dialog).getByRole("button", { name: "Publish" }).hasAttribute("disabled")).toBe(false);
  });

  it("guards duplicate posts and busy Escape without dropping the draft", async () => {
    const publishing = deferred<unknown>();
    mocks.request.mockImplementation((url: string, options?: RequestInit) => {
      if (url === "/api/circles/builders") return Promise.resolve({ circle: community() });
      if (url.endsWith("/posts?limit=50")) return Promise.resolve({ posts: [] });
      if (url.endsWith("/posts") && options?.method === "POST") return publishing.promise;
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Start discussion" }));
    const dialog = screen.getByRole("dialog", { name: "Start a discussion" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Discussion" }), { target: { value: "Useful question about engineering reviews." } });
    const form = dialog.querySelector("form");
    if (!form) throw new Error("The discussion dialog requires a form.");
    fireEvent.submit(form); fireEvent.submit(form); fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Start a discussion" }).getAttribute("aria-busy")).toBe("true");
    expect(mocks.request.mock.calls.filter(([url, options]) => url.endsWith("/posts") && options?.method === "POST")).toHaveLength(1);
    await act(async () => publishing.reject(new NexusApiError("Please retry.", 503, "SERVICE_UNAVAILABLE")));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Please retry.");
  });

  it("ignores stale Circle responses after navigating to another community", async () => {
    const older = deferred<unknown>();
    mocks.request.mockImplementation((url: string) => {
      if (url === "/api/circles/builders") return older.promise;
      if (url === "/api/circles/designers") return Promise.resolve({ circle: community({ id: "designers", name: "Design Exchange" }) });
      if (url.endsWith("/posts?limit=50")) return Promise.resolve({ posts: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    const { rerender } = render(<CircleDetail circleId="builders" />);
    rerender(<CircleDetail circleId="designers" />);
    await ready("Design Exchange");
    await act(async () => older.resolve({ circle: community() }));
    expect(screen.queryByRole("heading", { name: "Practical Builders", level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { name: "Design Exchange", level: 1 })).toBeDefined();
  });

  it("shows recoverable load errors and reloads actual content", async () => {
    let fail = true;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") { if (fail) throw new NexusApiError("Please retry this Circle.", 503, "SERVICE_UNAVAILABLE"); return { circle: community() }; }
      if (url.endsWith("/posts?limit=50")) return { posts: [] };
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready();
    expect(screen.getByRole("button", { name: "Start discussion" })).toBeDefined();
  });

  it("generates a grounded discussion summary only on demand", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.endsWith("/posts?limit=50")) return { posts: [post()] };
      if (url.endsWith("/summary")) return { summary: { summary: "Members discussed practical onboarding reviews.", themes: ["Onboarding"] } };
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/summary"))).toBe(false);
    fireEvent.click(screen.getByText("Discussion brief", { exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Generate summary" }));
    await screen.findByText("Members discussed practical onboarding reviews.", { exact: true });
    expect(mocks.request.mock.calls.some(([url, options]) => url === "/api/circles/builders/summary" && options?.method === "POST")).toBe(true);
    expect(screen.getByText("Onboarding", { exact: true })).toBeDefined();
  });

  it("keeps private invitation content hidden when acceptance fails", async () => {
    const invited = community({ visibility: "INVITE_ONLY", preview: true, viewerMembership: { role: "MEMBER", status: "PENDING", invitedAt: "2026-09-28T09:30:00.000Z" } });
    mocks.request.mockImplementation(async (url: string) => {
      if (url.endsWith("/invitation")) throw new NexusApiError("This invitation could not be accepted. Please retry.", 503, "SERVICE_UNAVAILABLE");
      return { circle: { ...invited, members: [], memberCount: 0, tags: [] } };
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
    expect((await screen.findByRole("alert")).textContent).toContain("This invitation could not be accepted. Please retry.");
    expect(screen.getByRole("button", { name: "Accept invitation" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
    expect(mocks.request.mock.calls.some(([url]) => url.endsWith("/posts?limit=50"))).toBe(false);
  });

  it("does not claim a successful membership without a confirmed status", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") return { circle: community({ viewerMembership: null }) };
      if (url.endsWith("/posts?limit=50")) return { posts: [] };
      if (url.endsWith("/join")) return { member: {} };
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    expect((await screen.findByRole("alert")).textContent).toContain("membership could not be updated");
    expect(screen.queryByRole("button", { name: "Start discussion" })).toBeNull();
    expect(screen.getByRole("button", { name: "Join Circle" }).hasAttribute("disabled")).toBe(false);
  });

  it("retains the draft if the post endpoint does not confirm a created discussion", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.endsWith("/posts?limit=50")) return { posts: [] };
      if (url.endsWith("/posts") && options?.method === "POST") return {};
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Start discussion" }));
    const dialog = screen.getByRole("dialog", { name: "Start a discussion" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Discussion" }), { target: { value: "A draft that must remain until publishing is confirmed." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Discussion could not be published");
    expect((within(dialog).getByRole("textbox", { name: "Discussion" }) as HTMLTextAreaElement).value).toBe("A draft that must remain until publishing is confirmed.");
  });

  it("rejects blank summary responses instead of presenting fabricated discussion themes", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.endsWith("/posts?limit=50")) return { posts: [post()] };
      if (url.endsWith("/summary")) return { summary: { summary: " ", themes: ["Unverified topic"] } };
      throw new Error(`Unexpected request: ${url}`);
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByText("Discussion brief", { exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Generate summary" }));
    expect((await screen.findByRole("alert")).textContent).toContain("summary could not be generated");
    expect(screen.queryByText("Unverified topic", { exact: true })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate summary" }).hasAttribute("disabled")).toBe(false);
  });

  it("submits search and structured filters to the Circle API instead of filtering one local page", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/circles/builders" ? { circle: community() } : { posts: [post()], nextCursor: null });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.change(screen.getByRole("textbox", { name: "Search discussions" }), { target: { value: "  useful reviews  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search discussions" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url.includes("q=useful+reviews"))).toBe(true));
    fireEvent.change(screen.getByRole("combobox", { name: "Discussion type" }), { target: { value: "QUESTION" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Discussion view" }), { target: { value: "saved" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort discussions" }), { target: { value: "oldest" } });
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url.includes("type=QUESTION") && url.includes("view=saved") && url.includes("sort=oldest"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Search discussions" }) as HTMLInputElement).value).toBe(""));
  });

  it("appends cursor pages once and preserves the first page when loading more fails", async () => {
    let fail = true;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.includes("cursor=page2")) { if (fail) throw new Error("offline"); return { posts: [post(), { ...post("second"), title: "Second discussion" }], nextCursor: null }; }
      return { posts: [post()], nextCursor: "page2" };
    });
    const { container } = render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Load more discussions" }));
    expect((await screen.findByRole("alert")).textContent).toContain("More discussions could not be loaded");
    expect(container.querySelectorAll(".circle-post-card")).toHaveLength(1);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Load more discussions" }));
    await screen.findByText("Second discussion");
    expect(container.querySelectorAll(".circle-post-card")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Load more discussions" })).toBeNull();
  });

  it("ignores a delayed old cursor page after the discussion filter changes", async () => {
    const older = deferred<{ posts: ReturnType<typeof post>[]; nextCursor: null }>();
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (url.includes("cursor=page2")) return older.promise;
      if (url.includes("view=saved")) return { posts: [{ ...post("saved"), title: "Saved result" }], nextCursor: null };
      return { posts: [post()], nextCursor: "page2" };
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Load more discussions" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Discussion view" }), { target: { value: "saved" } });
    await screen.findByText("Saved result");
    await act(async () => older.resolve({ posts: [{ ...post("late"), title: "Stale result" }], nextCursor: null }));
    expect(screen.queryByText("Stale result")).toBeNull();
  });

  it("publishes real questions through the shared creation schema", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/circles/builders") return { circle: community() };
      if (options?.method === "POST") return { post: { id: "new-question" } };
      return { posts: [], nextCursor: null };
    });
    render(<CircleDetail circleId="builders" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Start discussion" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Post type" }), { target: { value: "QUESTION" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Discussion" }), { target: { value: "How can we improve onboarding?" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url, options]) => url.endsWith("/posts") && options?.method === "POST" && JSON.parse(options.body as string).type === "QUESTION")).toBe(true));
  });

  it("loads a shared discussion directly without depending on the first feed page", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/circles/builders" ? { circle: community() } : { post: { ...post("older-post"), circleId: "builders" } });
    render(<CircleDetail circleId="builders" postId="older-post" />);
    await ready();
    expect(screen.getByText(post().sanitizedBody, { exact: true })).toBeDefined();
    expect(mocks.request.mock.calls.some(([url]) => url === "/api/circle-posts/older-post")).toBe(true);
    expect(screen.getByRole("link", { name: "All discussions" }).getAttribute("href")).toBe("/circles/builders");
    expect(screen.queryByRole("textbox", { name: "Search discussions" })).toBeNull();
  });

  it("does not display a shared post under the wrong Circle", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/circles/builders" ? { circle: community() } : { post: { ...post("other"), circleId: "another-circle" } });
    render(<CircleDetail circleId="builders" postId="other" />);
    await ready();
    expect(screen.getByText("Discussions unavailable")).toBeDefined();
    expect(screen.queryByText(post().sanitizedBody, { exact: true })).toBeNull();
  });
});
