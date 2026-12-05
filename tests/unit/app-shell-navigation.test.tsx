// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngagementStreamStatus } from "@/components/nexus/engagement-stream-context";

const mocks = vi.hoisted(() => ({
  pathname: "/home",
  engagementStatus: "idle" as EngagementStreamStatus,
  request: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => mocks.router,
}));
vi.mock("next/link", () => ({
  default: ({ children, onClick, ...props }: React.ComponentProps<"a">) => (
    <a {...props} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a>
  ),
}));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));
vi.mock("@/components/nexus/use-engagement-stream", async (original) => {
  const actual = await original<typeof import("@/components/nexus/use-engagement-stream")>();
  return {
    ...actual,
    useEngagementStream: () => ({ ...actual.useEngagementStream(), status: mocks.engagementStatus }),
  };
});

import { AppShell } from "@/components/nexus/app-shell";
import { NEXION_PROFILE_CHANGED_EVENT } from "@/components/nexus/profile-events";

function memberProfile(avatarUrl?: string | null) {
  return { user: { planCode: "FREE", profile: { firstName: "Navigator", lastName: "Member", avatarUrl } } };
}

function shellAvatars() {
  return [
    within(screen.getByRole("banner")).getByRole("img", { name: "Navigator's avatar" }),
  ] as const;
}

async function renderShell() {
  const view = render(<AppShell><h1>Current page</h1></AppShell>);
  await within(screen.getByRole("banner")).findByRole("img", { name: "Navigator's avatar" });
  return view;
}

function openNavigationMenu() {
  fireEvent.click(screen.getByRole("button", { name: "More navigation" }));
  return screen.getByRole("dialog", { name: "More navigation" });
}

describe("header and connection request navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pathname = "/home";
    mocks.engagementStatus = "idle";
    mocks.request.mockResolvedValue({ user: { planCode: "FREE", profile: { firstName: "Navigator", lastName: "Member" } } });
  });
  afterEach(cleanup);

  it("keeps Connections in the desktop header and mobile quick actions, outside secondary navigation", async () => {
    await renderShell();
    const menu = openNavigationMenu();
    const quickActions = within(menu).getByRole("group", { name: "Quick actions" });
    expect(within(quickActions).getByRole("link", { name: "Connection requests" }).getAttribute("href")).toBe("/connections");
    expect(within(menu).getByRole("navigation", { name: "Secondary navigation" }).querySelector('a[href="/connections"]')).toBeNull();
    const requestsLink = within(screen.getByRole("banner")).getByRole("link", { name: "Connection requests" });
    expect(requestsLink.getAttribute("href")).toBe("/connections");
    expect(requestsLink.getAttribute("title")).toBe("Connection requests");
  });

  it("marks Connections as the active primary navigation destination", async () => {
    mocks.pathname = "/connections";
    await renderShell();
    const primaryNavigation = screen.getByRole("navigation", { name: "Network shortcuts" });
    expect(within(primaryNavigation).getByRole("link", { name: "Connection requests" }).getAttribute("aria-current")).toBe("page");
    expect(within(primaryNavigation).getByRole("link", { name: "Home overview" }).getAttribute("aria-current")).toBeNull();
    const menu = openNavigationMenu();
    expect(within(menu).getByRole("link", { name: "Connection requests" }).getAttribute("aria-current")).toBe("page");
    expect(menu.querySelectorAll('a[aria-current="page"]')).toHaveLength(1);
    const more = screen.getByRole("button", { name: "More navigation" });
    expect(more.getAttribute("data-mobile-active")).toBe("true");
    expect(more.getAttribute("data-active")).toBeNull();
  });

  it("keeps the five network shortcuts distinct from secondary navigation", async () => {
    await renderShell();
    openNavigationMenu();
    const shortcuts = within(screen.getByRole("navigation", { name: "Network shortcuts" }));
    expect(shortcuts.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/home", "/discover", "/connections", "/messages", "/opportunities",
    ]);
    expect(shortcuts.getByRole("link", { name: "Home overview" }).getAttribute("aria-current")).toBe("page");
    expect(shortcuts.getByRole("link", { name: "Discover overview" }).getAttribute("aria-current")).toBeNull();
    expect(shortcuts.getAllByRole("link", { name: /^Connection requests$/ })).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "Quick actions" })).getAllByRole("link", { name: /^Connection requests$/ })).toHaveLength(1);
    const workspace = within(screen.getByRole("navigation", { name: "Secondary navigation" }));
    for (const name of ["Feed", "Matches", "Circles", "Events", "Journeys", "Constellations", "Referrals", "Kinlume Agent", "Human Compiler"]) {
      expect(workspace.getByRole("link", { name: new RegExp(`^${name}$`) })).toBeDefined();
    }
    expect(screen.getByRole("main").id).toBe("main-content");
  });

  it("keeps member identity in the header and exposes a discoverable search shortcut", async () => {
    await renderShell();
    openNavigationMenu();
    const workspace = within(screen.getByRole("dialog", { name: "More navigation" }));
    expect(workspace.queryByText("Navigator", { exact: true })).toBeNull();
    expect(workspace.queryByRole("link", { name: "View your identity" })).toBeNull();
    expect(workspace.queryByRole("img", { name: "Navigator's avatar" })).toBeNull();
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "View your profile" }).getAttribute("href")).toBe("/profile");
    const search = within(screen.getByRole("banner")).getByRole("button", { name: "Open search" });
    expect(search.getAttribute("aria-haspopup")).toBe("dialog");
    expect(search.getAttribute("aria-keyshortcuts")).toBe("Control+k Meta+k");
  });

  it("omits the visible keyboard badge while preserving the search shortcut", async () => {
    await renderShell();
    const search = within(screen.getByRole("banner")).getByRole("button", { name: "Open search" });
    expect(search.querySelector("kbd, .lucide-command")).toBeNull();
    expect(search.getAttribute("aria-keyshortcuts")).toBe("Control+k Meta+k");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    expect(document.activeElement).toBe(within(dialog).getByRole("combobox", { name: "Search Kinlume" }));
  });

  it("scrolls only command results when keyboard selection leaves their viewport", async () => {
    await renderShell();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    const input = within(dialog).getByRole("combobox", { name: "Search Kinlume" });
    const results = dialog.querySelector<HTMLElement>("[data-search-results]")!;
    const second = dialog.querySelector<HTMLElement>("#nexion-command-1")!;
    const first = dialog.querySelector<HTMLElement>("#nexion-command-0")!;
    const rect = (top: number, bottom: number) => ({ x: 0, y: top, width: 200, height: bottom - top, top, bottom, left: 0, right: 200, toJSON: () => ({}) });
    const viewportSpy = vi.spyOn(results, "getBoundingClientRect").mockReturnValue(rect(100, 200));
    const secondSpy = vi.spyOn(second, "getBoundingClientRect").mockReturnValue(rect(230, 268));
    const firstSpy = vi.spyOn(first, "getBoundingClientRect").mockReturnValue(rect(32, 70));
    const pageScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(results.scrollTop).toBe(68);
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(results.scrollTop).toBe(0);
      secondSpy.mockReturnValue(rect(230.25, 268.25));
      firstSpy.mockReturnValue(rect(31.25, 69.25));
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(results.scrollTop).toBe(69);
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(results.scrollTop).toBe(0);
      expect(pageScroll).not.toHaveBeenCalled();
    } finally {
      viewportSpy.mockRestore(); secondSpy.mockRestore(); firstSpy.mockRestore(); pageScroll.mockRestore();
    }
  });

  it("keeps search input outside the shared scroll body so short screens cannot collapse results", async () => {
    await renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    const scrollBody = dialog.querySelector<HTMLElement>("[data-search-results]")!;
    expect(scrollBody).not.toBeNull();
    expect(scrollBody.contains(within(dialog).getByRole("combobox"))).toBe(false);
    expect(scrollBody.contains(within(dialog).getByRole("button", { name: "Close search" }))).toBe(false);
    expect(scrollBody.contains(within(dialog).getByRole("link", { name: "People" }))).toBe(true);
    expect(scrollBody.contains(within(dialog).getAllByRole("option")[0]!)).toBe(true);
    expect(scrollBody.contains(within(dialog).getByRole("link", { name: "Search the entire network" }))).toBe(true);
  });

  it("keeps More limited to nine secondary destinations, three account links, and a mobile connection shortcut", async () => {
    const view = await renderShell();
    expect(view.container.querySelector("aside, .sidebar, #nexus-primary-sidebar")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "More navigation" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const menu = within(openNavigationMenu());
    expect(menu.getByRole("heading", { name: "More", level: 2 })).toBeDefined();
    const navigation = menu.getByRole("navigation", { name: "Secondary navigation" });
    expect(within(navigation).getAllByRole("group").map((group) => group.getAttribute("aria-label"))).toEqual([
      "Community", "Tools & teams",
    ]);
    const destinations = [
      ["Feed", "/feed"],
      ["Matches", "/matches"],
      ["Circles", "/circles"], ["Events", "/events"], ["Journeys", "/journeys"],
      ["Kinlume Agent", "/agent"], ["Human Compiler", "/compiler"],
      ["Constellations", "/constellations"], ["Referrals", "/referrals"],
      ["View plan", "/billing"], ["Settings", "/settings"], ["Help & safety", "/help"],
    ];
    for (const [name, href] of destinations) {
      expect(menu.getByRole("link", { name }).getAttribute("href")).toBe(href);
    }
    const hrefs = menu.getAllByRole("link").map((link) => link.getAttribute("href"));
    // jsdom does not apply responsive styles; browser tests verify that Quick
    // actions are available only when their desktop header controls are hidden.
    expect(hrefs).toEqual(["/connections", ...destinations.map(([, href]) => href)]);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(within(navigation).getAllByRole("link")).toHaveLength(9);
    for (const href of ["/home", "/discover", "/messages", "/opportunities", "/profile"]) {
      expect(hrefs).not.toContain(href);
      expect(view.container.querySelector(`header a[href="${href}"]`)).not.toBeNull();
    }
    expect(within(screen.getByRole("navigation", { name: "Mobile navigation" })).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/home", "/discover", "/messages", "/opportunities", "/profile",
    ]);
    expect(menu.getByRole("button", { name: "Log out" })).toBeDefined();
    expect(navigation.querySelector('[aria-current="page"]')).toBeNull();
  });

  it("closes More when the mobile connection shortcut is chosen", async () => {
    await renderShell();
    const trigger = screen.getByRole("button", { name: "More navigation" });
    trigger.focus();
    const menu = openNavigationMenu();
    const quickActions = within(menu).getByRole("group", { name: "Quick actions" });
    fireEvent.click(within(quickActions).getByRole("link", { name: "Connection requests" }));
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.body.style.overflow).toBe("");
    expect(document.activeElement).toBe(trigger);
  });

  it("uses the same persistent theme action from mobile More without closing the menu", async () => {
    const previousTheme = document.documentElement.dataset.theme;
    const previousPreference = window.localStorage.getItem("nexus-theme");
    document.documentElement.dataset.theme = "light";
    try {
      await renderShell();
      const menu = openNavigationMenu();
      const toggle = within(within(menu).getByRole("group", { name: "Quick actions" })).getByRole("button");
      fireEvent.click(toggle);
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(window.localStorage.getItem("nexus-theme")).toBe("dark");
      expect(screen.getByRole("dialog", { name: "More navigation" })).toBe(menu);

      fireEvent.keyDown(window, { key: "Escape" });
      const reopened = openNavigationMenu();
      fireEvent.click(within(within(reopened).getByRole("group", { name: "Quick actions" })).getByRole("button"));
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(window.localStorage.getItem("nexus-theme")).toBe("light");
    } finally {
      if (previousTheme === undefined) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = previousTheme;
      if (previousPreference === null) window.localStorage.removeItem("nexus-theme");
      else window.localStorage.setItem("nexus-theme", previousPreference);
    }
  });

  it("still changes the mobile theme when preference storage is unavailable", async () => {
    const previousTheme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = "light";
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage unavailable"); });
    try {
      await renderShell();
      const menu = openNavigationMenu();
      fireEvent.click(within(within(menu).getByRole("group", { name: "Quick actions" })).getByRole("button"));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(screen.getByRole("dialog", { name: "More navigation" })).toBe(menu);
      expect(storage).toHaveBeenCalledWith("nexus-theme", "dark");
    } finally {
      storage.mockRestore();
      if (previousTheme === undefined) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = previousTheme;
    }
  });

  it("preserves visible menu focus during resize and recovers focus from a disappearing mobile action", async () => {
    const changes = new EventTarget();
    const media = {
      matches: true,
      media: "(max-width: 600px)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => changes.addEventListener(type, listener)),
      removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => changes.removeEventListener(type, listener)),
      dispatchEvent: (event: Event) => changes.dispatchEvent(event),
    };
    const matchMedia = vi.fn(() => media);
    vi.stubGlobal("matchMedia", matchMedia);
    let view: ReturnType<typeof render> | undefined;
    try {
      view = await renderShell();
      let menu = openNavigationMenu();
      expect(matchMedia).toHaveBeenCalledWith("(max-width: 600px)");
      const connections = within(menu).getByRole("link", { name: "Connection requests" });
      connections.focus();
      act(() => { media.dispatchEvent(new Event("change")); });
      expect(document.activeElement).toBe(connections);

      act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
      expect(document.activeElement).toBe(within(menu).getByRole("button", { name: "Close navigation menu" }));
      expect(screen.getByRole("dialog", { name: "More navigation" })).toBe(menu);

      act(() => { media.matches = true; media.dispatchEvent(new Event("change")); });
      connections.focus();
      // Browsers can blur a display:none action before the media change event.
      // Preserve the modal's focus boundary even when its old target is lost.
      connections.blur();
      expect(document.activeElement).toBe(document.body);
      act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
      expect(document.activeElement).toBe(within(menu).getByRole("button", { name: "Close navigation menu" }));
      expect(screen.getByRole("dialog", { name: "More navigation" })).toBe(menu);

      const circles = within(menu).getByRole("link", { name: "Circles" });
      circles.focus();
      act(() => { media.matches = true; media.dispatchEvent(new Event("change")); });
      expect(document.activeElement).toBe(circles);
      act(() => { media.matches = false; media.dispatchEvent(new Event("change")); });
      expect(document.activeElement).toBe(circles);

      fireEvent.keyDown(window, { key: "Escape" });
      expect(media.removeEventListener).toHaveBeenNthCalledWith(1, "change", media.addEventListener.mock.calls[0]?.[1]);
      menu = openNavigationMenu();
      expect(screen.getByRole("dialog", { name: "More navigation" })).toBe(menu);
      view.unmount();
      expect(media.addEventListener).toHaveBeenCalledTimes(2);
      expect(media.removeEventListener).toHaveBeenCalledTimes(2);
      expect(media.removeEventListener).toHaveBeenNthCalledWith(2, "change", media.addEventListener.mock.calls[1]?.[1]);
      expect(document.body.style.overflow).toBe("");
    } finally {
      view?.unmount();
      vi.unstubAllGlobals();
    }
  });

  it.each<EngagementStreamStatus>(["idle", "connecting", "live", "fallback", "paused", "signed-out"])(
    "keeps connection-status infrastructure out of More when the stream is %s",
    async (status) => {
      mocks.engagementStatus = status;
      await renderShell();
      const menu = openNavigationMenu();
      expect(within(menu).queryByText(/^(?:Live updates|Updates delayed|Updates paused|Session ended|Connecting|Updates idle)$/)).toBeNull();
      expect(within(menu).queryByRole("status")).toBeNull();
      expect(menu.querySelector(".engagement-connection-status, .lucide-wifi, .lucide-wifi-off")).toBeNull();
      expect(within(menu).getByRole("link", { name: "Kinlume Agent" }).getAttribute("href")).toBe("/agent");
      expect(within(screen.getByRole("banner")).getByRole("link", { name: /^Notifications,/ }).getAttribute("href")).toBe("/notifications");
    },
  );

  it("organizes More into readable community and tools groups with distinct destinations", async () => {
    await renderShell();
    const menu = within(openNavigationMenu());
    const community = within(menu.getByRole("group", { name: "Community" }));
    const tools = within(menu.getByRole("group", { name: "Tools & teams" }));
    expect(community.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/matches", "/circles", "/events", "/journeys",
    ]);
    expect(tools.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/agent", "/compiler", "/constellations", "/referrals",
    ]);
    const secondary = within(menu.getByRole("navigation", { name: "Secondary navigation" }));
    expect(secondary.getAllByRole("link").every((link) => link.getAttribute("aria-label")?.trim())).toBe(true);
  });

  it.each(["/circles", "/circles/circle-id"])("marks only the relevant secondary link active at %s", async (pathname) => {
    mocks.pathname = pathname;
    await renderShell();
    const menu = openNavigationMenu();
    const activeLinks = menu.querySelectorAll('a[aria-current="page"]');
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks.item(0)?.getAttribute("href")).toBe("/circles");
    expect(screen.getByRole("button", { name: "More navigation" }).getAttribute("data-active")).toBe("true");
    expect(within(screen.getByRole("navigation", { name: "Network shortcuts" })).getAllByRole("link").every((link) => !link.hasAttribute("aria-current"))).toBe(true);
  });

  it.each(["/billing", "/settings", "/help"])("indicates More is active for account destination %s", async (pathname) => {
    mocks.pathname = pathname;
    await renderShell();
    expect(screen.getByRole("button", { name: "More navigation" }).getAttribute("data-active")).toBe("true");
  });

  it("contains More menu focus and returns it to the trigger after Escape, close, and backdrop dismissal", async () => {
    await renderShell();
    const trigger = screen.getByRole("button", { name: "More navigation" });
    trigger.focus();
    let dialog = openNavigationMenu();
    const close = within(dialog).getByRole("button", { name: "Close navigation menu" });
    expect(document.activeElement).toBe(close);
    expect(document.body.style.overflow).toBe("hidden");
    const focusable = dialog.querySelectorAll("a[href], button");
    expect(focusable[0]).toBe(close);
    expect(focusable[focusable.length - 1]).toBe(within(dialog).getByRole("button", { name: "Log out" }));
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Log out" }));
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("");

    dialog = openNavigationMenu();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close navigation menu" }));
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();

    dialog = openNavigationMenu();
    const backdropMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    fireEvent(dialog.parentElement!, backdropMouseDown);
    expect(backdropMouseDown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
  });

  it("hands off from More to global search without retaining two modal dialogs", async () => {
    await renderShell();
    openNavigationMenu();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
    const search = screen.getByRole("dialog", { name: "Search Kinlume" });
    expect(document.activeElement).toBe(within(search).getByRole("combobox", { name: "Search Kinlume" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("displays the saved profile photo in the clickable header", async () => {
    const avatarUrl = "/api/media/member-photo";
    mocks.request.mockResolvedValue(memberProfile(avatarUrl));
    await renderShell();
    openNavigationMenu();

    const profileLink = within(screen.getByRole("banner")).getByRole("link", { name: "View your profile" });
    expect(profileLink.getAttribute("href")).toBe("/profile");
    expect(profileLink.querySelector("img")?.getAttribute("loading")).toBe("eager");
    for (const avatar of shellAvatars()) {
      expect(avatar.querySelector("img")?.getAttribute("src")).toBe(avatarUrl);
      expect(avatar.textContent).not.toContain("NM");
    }
  });

  it.each([undefined, null, ""])("keeps an accessible initials fallback when the saved photo is %s", async (avatarUrl) => {
    mocks.request.mockResolvedValue(memberProfile(avatarUrl));
    await renderShell();
    openNavigationMenu();
    for (const avatar of shellAvatars()) {
      expect(avatar.querySelector("img")).toBeNull();
      expect(avatar.textContent).toBe("NM");
    }
  });

  it("refreshes the header photo after upload and removes it after deletion without navigation", async () => {
    mocks.request.mockResolvedValue(memberProfile("/api/media/previous-photo"));
    await renderShell();
    openNavigationMenu();

    mocks.request.mockResolvedValue(memberProfile("/api/media/new-photo"));
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));
    await waitFor(() => {
      for (const avatar of shellAvatars()) expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/new-photo");
    });

    mocks.request.mockResolvedValue(memberProfile(null));
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));
    await waitFor(() => {
      for (const avatar of shellAvatars()) {
        expect(avatar.querySelector("img")).toBeNull();
        expect(avatar.textContent).toBe("NM");
      }
    });
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it("falls back for a failed photo but displays a replacement photo after it is saved", async () => {
    mocks.request.mockResolvedValue(memberProfile("/api/media/failed-photo"));
    await renderShell();
    openNavigationMenu();
    const [headerAvatar] = shellAvatars();
    const photo = headerAvatar.querySelector("img");
    expect(photo).not.toBeNull();
    fireEvent.error(photo!);

    for (const avatar of shellAvatars()) {
      expect(avatar.querySelector("img")).toBeNull();
      expect(avatar.textContent).toBe("NM");
    }

    mocks.request.mockResolvedValue(memberProfile("/api/media/replacement-photo"));
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));
    await waitFor(() => {
      for (const avatar of shellAvatars()) expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/replacement-photo");
    });
  });

  it("does not restore an outdated photo when a superseded profile request finishes last", async () => {
    mocks.request.mockResolvedValue(memberProfile("/api/media/initial-photo"));
    await renderShell();
    openNavigationMenu();

    let resolvePrevious!: (value: ReturnType<typeof memberProfile>) => void;
    const previousRequest = new Promise<ReturnType<typeof memberProfile>>((resolve) => { resolvePrevious = resolve; });
    mocks.request.mockImplementationOnce(() => previousRequest);
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));

    mocks.request.mockResolvedValue(memberProfile("/api/media/latest-photo"));
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));
    await waitFor(() => {
      for (const avatar of shellAvatars()) expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/latest-photo");
    });

    await act(async () => { resolvePrevious(memberProfile("/api/media/stale-photo")); });
    for (const avatar of shellAvatars()) expect(avatar.querySelector("img")?.getAttribute("src")).toBe("/api/media/latest-photo");
  });

  it("removes its profile refresh listener when the shell unmounts", async () => {
    const view = await renderShell();
    view.unmount();
    mocks.request.mockClear();
    fireEvent(window, new Event(NEXION_PROFILE_CHANGED_EVENT));
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("closes More after choosing Matches while keeping the five bottom tabs", async () => {
    await renderShell();
    expect(within(screen.getByRole("navigation", { name: "Mobile navigation" })).getAllByRole("link")).toHaveLength(5);
    const trigger = screen.getByRole("button", { name: "More navigation" });
    openNavigationMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Secondary navigation" })).getByRole("link", { name: "Matches" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
  });

  it("features Feed once above the More groups without crowding the header or bottom tabs", async () => {
    await renderShell();
    const menu = openNavigationMenu();
    const navigation = within(menu).getByRole("navigation", { name: "Secondary navigation" });
    const feed = within(navigation).getByRole("link", { name: "Feed" });
    expect(feed.getAttribute("href")).toBe("/feed");
    expect(feed.getAttribute("aria-describedby")).toBe("nexion-feed-navigation-description");
    expect(within(feed).getByText("Signals from your network").id).toBe("nexion-feed-navigation-description");
    expect(within(navigation).getAllByRole("link")[0]).toBe(feed);
    expect(within(navigation).getAllByRole("link", { name: "Feed" })).toHaveLength(1);
    expect(within(screen.getByRole("navigation", { name: "Network shortcuts" })).getAllByRole("link")).toHaveLength(5);
    expect(within(screen.getByRole("navigation", { name: "Mobile navigation" })).getAllByRole("link")).toHaveLength(5);
    fireEvent.click(feed);
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
    expect(screen.getByRole("button", { name: "More navigation" }).getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["/feed", "/feed/signal-id"])("keeps Feed and More active for %s", async (pathname) => {
    mocks.pathname = pathname;
    await renderShell();
    const menu = openNavigationMenu();
    const activeLinks = menu.querySelectorAll('a[aria-current="page"]');
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks.item(0)?.getAttribute("href")).toBe("/feed");
    expect(screen.getByRole("button", { name: "More navigation" }).getAttribute("data-active")).toBe("true");
  });

  it.each(["feed", "signals", "needs", "offers"])("finds Feed from the command query %s", async (query) => {
    await renderShell();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Search Kinlume" }), { target: { value: query } });
    fireEvent.click(within(dialog).getByRole("option", { name: "Feed" }));
    expect(mocks.router.push).toHaveBeenCalledWith("/feed");
    expect(screen.queryByRole("dialog", { name: "Search Kinlume" })).toBeNull();
  });

  it.each(["incoming", "friend requests"])("finds Connections from the command palette query %s", async (query) => {
    await renderShell();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Search Kinlume" }), { target: { value: query } });
    fireEvent.click(within(dialog).getByRole("option", { name: "Connections" }));
    expect(mocks.router.push).toHaveBeenCalledWith("/connections");
    expect(screen.queryByRole("dialog", { name: "Search Kinlume" })).toBeNull();
  });

  it("navigates command results with arrow keys and Enter", async () => {
    await renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Discover" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.router.push).toHaveBeenCalledWith("/discover");
  });

  it("searches the live network for a query without a matching page", async () => {
    await renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    fireEvent.change(input, { target: { value: "Aisha Khan" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.router.push).toHaveBeenCalledWith("/search?q=Aisha%20Khan");
  });

  it("searches submitted terms first instead of accidentally navigating to a similarly named page", async () => {
    await renderShell();
    const callsBeforeSearch = mocks.request.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    fireEvent.change(input, { target: { value: "projects" } });
    expect(screen.getByRole("option", { name: "Search the network for “projects”" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: "Opportunities" })).toBeDefined();
    expect(mocks.request.mock.calls.length).toBe(callsBeforeSearch);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.router.push).toHaveBeenCalledWith("/search?q=projects");
  });

  it("offers compact typed category searches without making lookup requests while typing", async () => {
    await renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    const input = within(dialog).getByRole("combobox", { name: "Search Kinlume" });
    expect(within(dialog).getByRole("link", { name: "People" }).getAttribute("href")).toBe("/search?type=people");
    fireEvent.change(input, { target: { value: "  design & research  " } });
    for (const [name, type] of [["People", "people"], ["Opportunities", "opportunities"], ["Circles", "circles"], ["Events", "events"]]) {
      expect(within(dialog).getByRole("link", { name }).getAttribute("href")).toBe(`/search?type=${type}&q=design%20%26%20research`);
    }
    expect(mocks.request.mock.calls.some(([path]) => String(path).startsWith("/api/search"))).toBe(false);
    fireEvent.click(within(dialog).getByRole("link", { name: "People" }));
    expect(screen.queryByRole("dialog", { name: "Search Kinlume" })).toBeNull();
  });

  it("bounds lengthy queries, resets keyboard selection on clear, and keeps focus in search", async () => {
    await renderShell();
    const trigger = screen.getByRole("button", { name: "Open search" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    expect(input.getAttribute("maxlength")).toBe("160");
    fireEvent.change(input, { target: { value: "a".repeat(240) } });
    expect((input as HTMLInputElement).value).toHaveLength(160);
    fireEvent.click(screen.getByRole("button", { name: "Clear search query" }));
    expect((input as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("option", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("button", { name: "Clear search query" })).toBeNull();
    expect(screen.getByRole("link", { name: "Search the entire network" }).getAttribute("href")).toBe("/search");
  });

  it("does not submit an unfinished IME composition and supports first/last shortcut selection", async () => {
    await renderShell();
    fireEvent.click(screen.getByRole("button", { name: "Open search" }));
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    fireEvent.keyDown(input, { key: "End", altKey: true });
    expect(screen.getByRole("option", { name: "Help & safety" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Home", altKey: true });
    expect(screen.getByRole("option", { name: "Home" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.change(input, { target: { value: "東京" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Search Kinlume" })).toBeDefined();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.router.push).toHaveBeenCalledWith(`/search?q=${encodeURIComponent("東京")}`);
  });

  it("restores focus after a search-backdrop dismissal instead of focusing behind the dialog", async () => {
    await renderShell();
    const trigger = screen.getByRole("button", { name: "Open search" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    fireEvent(dialog.parentElement!, event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Search Kinlume" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("");
  });

  it.each([
    ["/notifications", "Notifications, checking unread count"],
    ["/profile", "View your profile"],
  ])("marks the header action for %s as the current destination", async (pathname, label) => {
    mocks.pathname = pathname;
    await renderShell();
    expect(within(screen.getByRole("banner")).getByRole("link", { name: label }).getAttribute("aria-current")).toBe("page");
  });

  it("contains dialog focus and restores the search trigger on Escape", async () => {
    await renderShell();
    const trigger = screen.getByRole("button", { name: "Open search" });
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByRole("combobox", { name: "Search Kinlume" });
    expect(document.activeElement).toBe(input);
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Search the entire network" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe("");
  });

  it("shows failed logout and keeps the current page available for retry", async () => {
    await renderShell();
    openNavigationMenu();
    mocks.request.mockRejectedValueOnce(new Error("Offline"));
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Could not log out. Please try again.");
    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Log out" }).hasAttribute("disabled")).toBe(false);
  });

  it("exposes Referrals in More without adding a sixth bottom tab", async () => {
    await renderShell();
    openNavigationMenu();
    const secondaryNavigation = screen.getByRole("navigation", { name: "Secondary navigation" });
    expect(within(secondaryNavigation).getByRole("link", { name: "Referrals" }).getAttribute("href")).toBe("/referrals");
    expect(within(screen.getByRole("navigation", { name: "Mobile navigation" })).getAllByRole("link")).toHaveLength(5);
    fireEvent.click(within(secondaryNavigation).getByRole("link", { name: "Referrals" }));
    expect(screen.getByRole("button", { name: "More navigation" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog", { name: "More navigation" })).toBeNull();
  });

  it("marks Referrals active and finds it from invite and reward command queries", async () => {
    mocks.pathname = "/referrals";
    await renderShell();
    openNavigationMenu();
    const secondaryNavigation = screen.getByRole("navigation", { name: "Secondary navigation" });
    expect(within(secondaryNavigation).getByRole("link", { name: "Referrals" }).getAttribute("aria-current")).toBe("page");

    for (const query of ["invite", "rewards"]) {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      const dialog = screen.getByRole("dialog", { name: "Search Kinlume" });
      fireEvent.change(within(dialog).getByRole("combobox", { name: "Search Kinlume" }), { target: { value: query } });
      fireEvent.click(within(dialog).getByRole("option", { name: "Referrals" }));
      expect(mocks.router.push).toHaveBeenLastCalledWith("/referrals");
    }
  });
});
