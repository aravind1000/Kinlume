"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { toggleTheme } from "@/lib/ui/theme";
import {
  Bell,
  BrainCircuit,
  CalendarDays,
  ChevronRight,
  CircleHelp,
  Compass,
  Home,
  LogOut,
  Layers3,
  Grid2X2,
  MessageCircle,
  Gift,
  Moon,
  Network,
  Route,
  Rss,
  Search,
  Settings,
  Sparkles,
  Sun,
  UserRound,
  UserPlus,
  UsersRound,
  X,
  BriefcaseBusiness
} from "lucide-react";
import { apiRequest, isUnauthorized } from "./api-client";
import { Avatar } from "./ui";
import { NexusMark } from "./brand";
import styles from "./app-shell.module.css";
import { NEXION_NOTIFICATIONS_CHANGED_EVENT } from "./notification-events";
import { useUnreadMessages } from "./use-unread-messages";
import { MessageAlerts } from "./message-alerts";
import { NEXION_PROFILE_CHANGED_EVENT } from "./profile-events";
import {
  clearEngagementStreamSession,
  EngagementStreamProvider,
} from "./use-engagement-stream";

type NavigationItem = {
  label: string;
  href: string;
  icon: typeof Home;
  mobile?: boolean;
  badge?: string;
  keywords?: string;
};

const primaryNavigation: NavigationItem[] = [
  { label: "Home", href: "/home", icon: Home, mobile: true, keywords: "today connections recommendations" },
  { label: "Discover", href: "/discover", icon: Compass, mobile: true, keywords: "people matches experts builders" },
  { label: "Matches", href: "/matches", icon: Sparkles, keywords: "compatibility connection" },
  { label: "Connections", href: "/connections", icon: UserPlus, keywords: "friend requests incoming accept invitations relationships" },
  { label: "Messages", href: "/messages", icon: MessageCircle, mobile: true, keywords: "conversation chat" },
  { label: "Opportunities", href: "/opportunities", icon: BriefcaseBusiness, mobile: true, keywords: "jobs projects cofounder" },
  { label: "Feed", href: "/feed", icon: Rss, keywords: "signals network updates questions needs offers progress" },
  { label: "Circles", href: "/circles", icon: UsersRound, keywords: "communities groups" },
  { label: "Events", href: "/events", icon: CalendarDays, keywords: "meetups calendar" },
  { label: "Journeys", href: "/journeys", icon: Route, keywords: "progress milestones updates follow" },
  { label: "Constellations", href: "/constellations", icon: Layers3, keywords: "teams collaboration projects tasks" },
  { label: "Referrals", href: "/referrals", icon: Gift, keywords: "invite referral rewards discoveries growth" },
  { label: "Profile", href: "/profile", icon: UserRound, mobile: true, keywords: "identity goals skills" }
];

const nexusTools: NavigationItem[] = [
  { label: "Kinlume Agent", href: "/agent", icon: BrainCircuit, keywords: "ai assistant search ask" },
  { label: "Human Compiler", href: "/compiler", icon: Network, keywords: "team constellation build" }
];

const menuSections = [
  { label: "Community", routes: ["/matches", "/circles", "/events", "/journeys"] },
  { label: "Tools & teams", routes: ["/agent", "/compiler", "/constellations", "/referrals"] },
];

const menuItems = [...primaryNavigation, ...nexusTools];

const mastheadNavigation = primaryNavigation.filter((item) =>
  ["/home", "/discover", "/connections", "/messages", "/opportunities"].includes(item.href),
);

const commandItems = [
  ...primaryNavigation,
  ...nexusTools,
  { label: "Notifications", href: "/notifications", icon: Bell, keywords: "alerts updates" },
  { label: "Search everything", href: "/search", icon: Search, keywords: "global people opportunities circles" },
  { label: "Settings & privacy", href: "/settings", icon: Settings, keywords: "account preferences privacy" },
  { label: "Plans & billing", href: "/billing", icon: BriefcaseBusiness, keywords: "subscription payment upgrade invoice" },
  { label: "Help & safety", href: "/help", icon: CircleHelp, keywords: "support report block privacy terms" },
];

const searchDestinations = [
  { label: "People", type: "people", icon: UsersRound },
  { label: "Opportunities", type: "opportunities", icon: BriefcaseBusiness },
  { label: "Circles", type: "circles", icon: UsersRound },
  { label: "Events", type: "events", icon: CalendarDays },
] as const;

function pathIsActive(pathname: string, href: string): boolean {
  return pathname === href || (href !== "/home" && pathname.startsWith(`${href}/`));
}

function NavItem({ item, pathname, onNavigate }: { item: NavigationItem; pathname: string; onNavigate?: () => void }) {
  const Icon = item.icon;
  const active = pathIsActive(pathname, item.href);
  return (
    <Link
      href={item.href}
      aria-label={item.label}
      title={item.label}
      onClick={onNavigate}
      className={`${styles.menuItem}${active ? ` ${styles.menuItemActive}` : ""}`}
      aria-current={active ? "page" : undefined}
    >
      <span className={styles.menuIcon}><Icon size={21} strokeWidth={1.7} aria-hidden="true" /></span>
      <span className={styles.menuItemLabel}>{item.label}</span>
      {item.badge ? <small>{item.badge}</small> : null}
    </Link>
  );
}

function ThemeToggle({ className = "", showLabel = false }: { className?: string; showLabel?: boolean }) {
  return (
    <button className={`icon-button ${className}`} type="button" onClick={toggleTheme}>
      <Sun className="theme-icon theme-icon-sun" size={18} aria-hidden="true" />
      <Moon className="theme-icon theme-icon-moon" size={18} aria-hidden="true" />
      <span className="sr-only theme-label-to-dark">Switch to dark theme</span>
      <span className="sr-only theme-label-to-light">Switch to light theme</span>
      {showLabel ? <><span className="theme-label-to-dark" aria-hidden="true">Dark theme</span><span className="theme-label-to-light" aria-hidden="true">Light theme</span></> : null}
    </button>
  );
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);

  const items = useMemo(() => {
    const normalized = query.toLowerCase().trim();
    if (!normalized) return commandItems;
    const matches = commandItems.filter((item) => `${item.label} ${item.keywords ?? ""}`.toLowerCase().includes(normalized));
    if (normalized.length >= 2) {
      matches.unshift({ label: `Search the network for “${query.trim()}”`, href: `/search?q=${encodeURIComponent(query.trim())}`, icon: Search });
    }
    return matches;
  }, [query]);

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('input, button:not([tabindex="-1"]), a[href]') ?? [])
        .filter((element) => !element.matches(":disabled"));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [onClose]);

  useEffect(() => {
    const selected = dialogRef.current?.querySelector<HTMLElement>(`#nexion-command-${selectedIndex}`);
    const results = selected?.closest<HTMLElement>("[data-search-results]");
    if (!selected || !results) return;
    const item = selected.getBoundingClientRect();
    const viewport = results.getBoundingClientRect();
    // Move only the search body, never the document underneath the dialog.
    // Round outwards so fractional layout pixels cannot clip a selected row.
    if (item.top < viewport.top) results.scrollTop = Math.floor(results.scrollTop + item.top - viewport.top);
    else if (item.bottom > viewport.bottom) results.scrollTop = Math.ceil(results.scrollTop + item.bottom - viewport.bottom);
  }, [query, selectedIndex]);

  function navigate(href: string) {
    router.push(href);
    onClose();
  }

  return (
    <div className={styles.searchBackdrop} role="presentation" onMouseDown={(event) => { event.preventDefault(); onClose(); }}>
      <section ref={dialogRef} id="nexion-search-dialog" className={styles.searchDialog} role="dialog" aria-modal="true" aria-label="Search Kinlume" onMouseDown={(event) => event.stopPropagation()}>
        <div className={styles.searchInputWrap}>
          <Search size={19} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => { setQuery(event.target.value.slice(0, 160)); setSelectedIndex(0); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length) {
                event.preventDefault();
                const direction = event.key === "ArrowDown" ? 1 : -1;
                setSelectedIndex((current) => (current + direction + items.length) % items.length);
              } else if ((event.key === "Home" || event.key === "End") && event.altKey && items.length) {
                event.preventDefault();
                setSelectedIndex(event.key === "Home" ? 0 : items.length - 1);
              } else if (event.key === "Enter" && items[selectedIndex]) {
                event.preventDefault();
                navigate(items[selectedIndex].href);
              }
            }}
            placeholder="People, skills, opportunities…"
            aria-label="Search Kinlume"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls="nexion-command-options"
            aria-activedescendant={items[selectedIndex] ? `nexion-command-${selectedIndex}` : undefined}
            aria-describedby="nexion-search-hint"
            autoComplete="off"
            maxLength={160}
            enterKeyHint="search"
          />
          {query ? <button className={styles.searchClear} type="button" onClick={() => { setQuery(""); setSelectedIndex(0); inputRef.current?.focus(); }} aria-label="Clear search query"><X size={15} aria-hidden="true" /></button> : null}
          <button className={styles.searchClose} type="button" onClick={onClose} aria-label="Close search">Esc</button>
        </div>
        <div className={styles.searchBody} data-search-results="">
        <div className={styles.searchCategories} aria-label="Search categories">
          {searchDestinations.map(({ label, type, icon: Icon }) => (
            <Link key={type} href={`/search?type=${type}${query.trim().length >= 2 ? `&q=${encodeURIComponent(query.trim())}` : ""}`} onClick={onClose}>
              <Icon size={14} aria-hidden="true" />{label}
            </Link>
          ))}
        </div>
        <div className={styles.searchResults}>
          <p className={styles.searchLabel}>{query ? "Search & shortcuts" : "Go to a page"}</p>
          <div id="nexion-command-options" role="listbox" aria-label="Pages and search actions">
          {items.length ? (
            items.map((item, index) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.href}
                  id={`nexion-command-${index}`}
                  type="button"
                  role="option"
                  aria-selected={selectedIndex === index}
                  tabIndex={-1}
                  onMouseMove={() => setSelectedIndex(index)}
                  onClick={() => navigate(item.href)}
                >
                  <span><Icon size={17} aria-hidden="true" /> {item.label}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              );
            })
          ) : (
            <div className={styles.searchEmpty}>Type at least two characters to search your network.</div>
          )}
          </div>
        </div>
        <p id="nexion-search-hint" className={styles.searchHint}>Search names, skills, or interests. Only results you can access are shown.</p>
        <footer className={styles.searchFooter}>
          <span><kbd>↑ ↓</kbd> Navigate <kbd>↵</kbd> Open</span>
          <Link href={query.trim().length >= 2 ? `/search?q=${encodeURIComponent(query.trim())}` : "/search"} onClick={onClose}>Search the entire network <ChevronRight size={14} aria-hidden="true" /></Link>
        </footer>
        </div>
      </section>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const moreActive = ["/feed", ...menuSections.flatMap((section) => section.routes), "/billing", "/settings", "/help"].some((route) => pathIsActive(pathname, route));
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [viewer, setViewer] = useState<{ id: string; firstName: string; initials: string; plan: string; avatarUrl?: string } | null>(null);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string>();
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const unreadMessages = useUnreadMessages(viewer?.id || null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const menuRef = useRef<HTMLElement>(null);
  const closeCommand = useCallback(() => setCommandOpen(false), []);

  useEffect(() => {
    if (!menuOpen) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    menuRef.current?.querySelector<HTMLElement>('button[aria-label="Close navigation menu"]')?.focus();
    const phoneLayout = window.matchMedia?.("(max-width: 600px)");
    function onLayoutChange() {
      // A utility focused on a phone disappears when switching to tablet layout.
      // The browser may already have blurred it to body before this event fires.
      const panel = menuRef.current;
      if (panel && (!panel.contains(document.activeElement)
        || (!phoneLayout?.matches && panel.querySelector(`.${styles.mobileQuickActions}`)?.contains(document.activeElement)))) {
        panel.querySelector<HTMLElement>('button[aria-label="Close navigation menu"]')?.focus();
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); setMenuOpen(false); }
      if (event.key !== "Tab") return;
      const focusable = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('a[href], button') ?? [])
        .filter((element) => !element.matches(":disabled"));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    window.addEventListener("keydown", onKeyDown);
    phoneLayout?.addEventListener("change", onLayoutChange);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      phoneLayout?.removeEventListener("change", onLayoutChange);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [menuOpen]);

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setMenuOpen(false);
        setCommandOpen((current) => !current);
      }
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    let active = true;
    let controller: AbortController | undefined;
    function refreshViewer() {
      controller?.abort();
      const requestController = new AbortController();
      controller = requestController;
      void apiRequest<unknown>("/api/me", { signal: requestController.signal })
        .then((data) => {
          if (!active || requestController.signal.aborted || typeof data !== "object" || data === null) return;
          const root = data as Record<string, unknown>;
          const record = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : root;
          const profile = typeof record.profile === "object" && record.profile !== null ? record.profile as Record<string, unknown> : record;
          const id = typeof record.id === "string" ? record.id : "";
          const firstName = typeof profile.firstName === "string" ? profile.firstName : "Kinlume member";
          const lastName = typeof profile.lastName === "string" ? profile.lastName : "";
          const initials = `${firstName[0] ?? "K"}${lastName[0] ?? ""}`.toUpperCase();
          const plan = typeof record.planCode === "string" ? record.planCode : "FREE";
          const avatarUrl = typeof profile.avatarUrl === "string" && profile.avatarUrl.trim() ? profile.avatarUrl : undefined;
          setViewer({ id, firstName, initials, plan, avatarUrl });
        })
        .catch((error: unknown) => {
          if (active && !requestController.signal.aborted && isUnauthorized(error)) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
        });
    }
    refreshViewer();
    window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, refreshViewer);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, refreshViewer);
    };
  }, [pathname, router]);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let queued = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;

    function clearTimer() {
      if (timer === undefined) return;
      window.clearTimeout(timer);
      timer = undefined;
    }

    function schedule() {
      clearTimer();
      if (stopped || document.visibilityState !== "visible") return;
      timer = window.setTimeout(requestRefresh, 30_000);
    }

    function requestRefresh() {
      if (stopped) return;
      clearTimer();
      if (document.visibilityState !== "visible") {
        queued = true;
        return;
      }
      if (inFlight) {
        queued = true;
        return;
      }

      queued = false;
      inFlight = true;
      controller = new AbortController();
      void apiRequest<unknown>("/api/notifications?limit=1", { signal: controller.signal })
        .then((payload) => {
          if (stopped || typeof payload !== "object" || payload === null) return;
          const count = (payload as Record<string, unknown>).unreadCount;
          if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) setUnreadCount(count);
        })
        .catch(() => { /* Retain the last verified count while the live read is unavailable. */ })
        .finally(() => {
          controller = null;
          inFlight = false;
          if (stopped) return;
          if (queued && document.visibilityState === "visible") {
            queued = false;
            requestRefresh();
            return;
          }
          schedule();
        });
    }

    function handleVisibilityChange() {
      if (document.visibilityState !== "visible") {
        clearTimer();
        return;
      }
      requestRefresh();
    }

    window.addEventListener("focus", requestRefresh);
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, requestRefresh);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    requestRefresh();

    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      window.removeEventListener("focus", requestRefresh);
      window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, requestRefresh);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await apiRequest<unknown>("/api/auth/logout", { method: "POST" });
      clearEngagementStreamSession();
      setViewer(null);
      router.replace("/login");
      router.refresh();
    } catch {
      setLogoutError("Could not log out. Please try again.");
    } finally {
      setLoggingOut(false);
    }
  }

  const handleStreamUnauthorized = useCallback(() => {
    router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [pathname, router]);

  return (
    <EngagementStreamProvider userId={viewer?.id || null} onUnauthorized={handleStreamUnauthorized}>
    <MessageAlerts />
    <div className={`app-shell ${styles.shell}`}>

      <div className="app-column">
        <header className="topbar">
          <div className={styles.headerInner}>
          <div className="topbar-left">
            <NexusMark />
            <button className="topbar-search" type="button" onClick={() => setCommandOpen(true)} aria-label="Open search" aria-haspopup="dialog" aria-expanded={commandOpen} aria-controls="nexion-search-dialog" aria-keyshortcuts="Control+k Meta+k" title="Search people, opportunities, and more (Ctrl/Cmd+K)">
              <Search size={17} aria-hidden="true" /> <span>Search<span className={styles.searchBrand}> Kinlume</span></span>
            </button>
          </div>
          <nav className={styles.mastheadNavigation} aria-label="Network shortcuts">
            {mastheadNavigation.map((item) => {
              const Icon = item.icon;
              const isRequests = item.href === "/connections";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`${styles.mastheadLink}${isRequests ? ` connection-requests-button ${styles.requestsLink}` : ""}`}
                  aria-label={isRequests ? "Connection requests" : item.href === "/messages" && unreadMessages !== null ? `Messages, ${unreadMessages} unread conversations` : `${item.label} overview`}
                  title={isRequests ? "Connection requests" : item.label}
                  aria-current={pathIsActive(pathname, item.href) ? "page" : undefined}
                >
                  <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
                  {item.href === "/messages" && unreadMessages !== null && unreadMessages > 0 ? <small className={styles.messageBadge} aria-hidden="true">{unreadMessages > 99 ? "99+" : unreadMessages}</small> : null}
                  <span>{item.label}</span>
                </Link>
              );
            })}
            <button className={`${styles.mastheadLink} ${styles.moreButton}`} type="button" onClick={() => setMenuOpen(true)} aria-label="More navigation" aria-haspopup="dialog" aria-expanded={menuOpen} aria-controls="nexion-more-menu" data-active={moreActive || undefined} data-mobile-active={pathIsActive(pathname, "/connections") || undefined} title="Feed, communities, tools, and account">
              <Grid2X2 size={19} strokeWidth={1.8} aria-hidden="true" /><span>More</span>
            </button>
          </nav>
          <div className="topbar-actions">
            <ThemeToggle className={styles.headerTheme} />
            <Link className="icon-button notification-button" href="/notifications" aria-current={pathIsActive(pathname, "/notifications") ? "page" : undefined} title="Notifications" aria-label={unreadCount === null ? "Notifications, checking unread count" : `Notifications, ${unreadCount} unread`}><Bell size={18} aria-hidden="true" />{unreadCount !== null && unreadCount > 0 ? <span className="notification-count-badge" aria-hidden="true">{unreadCount > 99 ? "99+" : unreadCount}</span> : null}</Link>
            <Link href="/profile" className="topbar-profile" aria-label="View your profile" aria-current={pathname === "/profile" ? "page" : undefined} title={viewer?.firstName ? `${viewer.firstName} · Your profile` : "Your profile"}>
              <Avatar initials={viewer?.initials ?? "K"} name={viewer?.firstName ?? "Your profile"} src={viewer?.avatarUrl !== failedAvatarUrl ? viewer?.avatarUrl : undefined} onPhotoError={() => setFailedAvatarUrl(viewer?.avatarUrl)} loading="eager" accent="blue" size="sm" />
            </Link>
          </div>
          </div>
        </header>

        <main className="app-main" id="main-content">{children}</main>
      </div>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {primaryNavigation.filter((item) => item.mobile).map((item) => {
          const Icon = item.icon;
          const active = pathIsActive(pathname, item.href);
          return (
            <Link key={item.href} href={item.href} className={active ? "is-active" : ""} aria-current={active ? "page" : undefined} aria-label={item.href === "/messages" && unreadMessages !== null ? `Messages, ${unreadMessages} unread conversations` : undefined}>
              <Icon size={20} />
              {item.href === "/messages" && unreadMessages !== null && unreadMessages > 0 ? <small className={styles.messageBadge} aria-hidden="true">{unreadMessages > 99 ? "99+" : unreadMessages}</small> : null}
              <span>{item.label === "Opportunities" ? "Work" : item.label}</span>
              {item.badge ? <i /> : null}
            </Link>
          );
        })}
      </nav>

      {menuOpen ? (
        <div className={styles.menuBackdrop} role="presentation" onMouseDown={(event) => { event.preventDefault(); setMenuOpen(false); }}>
          <section ref={menuRef} id="nexion-more-menu" className={styles.menuPanel} role="dialog" aria-modal="true" aria-label="More navigation" onMouseDown={(event) => event.stopPropagation()}>
            <div className={styles.menuHeading}>
              <div><h2>More</h2><p>Explore your network</p></div>
              <button className="icon-button" type="button" aria-label="Close navigation menu" onClick={() => setMenuOpen(false)}><X size={19} aria-hidden="true" /></button>
            </div>
            <div className={styles.menuBody}>
            <div className={styles.mobileQuickActions} role="group" aria-label="Quick actions">
              <Link className={styles.quickAction} href="/connections" aria-label="Connection requests" aria-current={pathIsActive(pathname, "/connections") ? "page" : undefined} onClick={() => setMenuOpen(false)}><UserPlus size={18} aria-hidden="true" /><span>Connections</span></Link>
              <ThemeToggle className={styles.quickAction} showLabel />
            </div>
            <nav className={styles.menuNavigation} aria-label="Secondary navigation">
              <Link className={styles.feedLink} href="/feed" aria-label="Feed" aria-describedby="nexion-feed-navigation-description" aria-current={pathIsActive(pathname, "/feed") ? "page" : undefined} onClick={() => setMenuOpen(false)}>
                <span className={styles.menuIcon}><Rss size={21} strokeWidth={1.7} aria-hidden="true" /></span>
                <span className={styles.feedLinkCopy}><strong>Feed</strong><span id="nexion-feed-navigation-description">Signals from your network</span></span>
                <ChevronRight size={17} aria-hidden="true" />
              </Link>
              {menuSections.map((section) => (
                <div className={styles.menuGroup} role="group" aria-label={section.label} key={section.label}>
                  <h3>{section.label}</h3>
                  <div className={styles.menuGrid}>
                  {section.routes.map((route) => {
                    const item = menuItems.find((candidate) => candidate.href === route)!;
                    return <NavItem key={item.href} item={item} pathname={pathname} onNavigate={() => setMenuOpen(false)} />;
                  })}
                  </div>
                </div>
              ))}
            </nav>
            <div className={styles.menuFooter}>
              <div className={styles.accountActions}>
                <Link href="/billing" aria-label="View plan" onClick={() => setMenuOpen(false)}><Sparkles size={16} aria-hidden="true" /><span>Plan</span></Link>
                <Link href="/settings" onClick={() => setMenuOpen(false)}><Settings size={16} aria-hidden="true" /><span>Settings</span></Link>
                <Link href="/help" aria-label="Help & safety" onClick={() => setMenuOpen(false)}><CircleHelp size={16} aria-hidden="true" /><span>Help</span></Link>
                <button type="button" onClick={logout} disabled={loggingOut}><LogOut size={16} aria-hidden="true" /><span>{loggingOut ? "Logging out…" : "Log out"}</span></button>
              </div>
            </div>
            {logoutError ? <p className={styles.logoutError} role="alert">{logoutError}</p> : null}
            </div>
          </section>
        </div>
      ) : null}
      {commandOpen ? <CommandPalette onClose={closeCommand} /> : null}
    </div>
    </EngagementStreamProvider>
  );
}
