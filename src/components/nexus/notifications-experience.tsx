"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell, BellOff, BriefcaseBusiness, CalendarDays, Check, CheckCheck, Circle, MailOpen, RefreshCw, Settings2, Sparkles, UsersRound } from "lucide-react";
import { z } from "zod";
import type { NotificationInboxCategory } from "@/domain/notification-inbox";
import { apiRequest, NexusApiError } from "./api-client";
import { dispatchNotificationsChanged, NEXION_NOTIFICATIONS_CHANGED_EVENT } from "./notification-events";
import styles from "./notifications-experience.module.css";

const categories = [
  { value: "all", label: "All categories" },
  { value: "connections", label: "Connections" },
  { value: "opportunities", label: "Opportunities" },
  { value: "community", label: "Community" },
  { value: "events", label: "Events" },
  { value: "system", label: "Recommendations & updates" },
] as const satisfies readonly { value: NotificationInboxCategory; label: string }[];
type Category = NotificationInboxCategory;
type ReadFilter = "all" | "unread";

const notificationSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
  type: z.string().min(1),
  actionUrl: z.string().nullable().optional(),
  readAt: z.string().datetime({ offset: true }).nullable(),
  createdAt: z.string().datetime({ offset: true }),
});
const pageSchema = z.object({
  notifications: z.array(notificationSchema).max(100),
  unreadCount: z.number().int().nonnegative().safe(),
  nextCursor: z.string().min(1).max(1024).nullable().optional().default(null),
}).refine((value) => new Set(value.notifications.map((item) => item.id)).size === value.notifications.length);
const mutationSchema = z.object({ updated: z.number().int().nonnegative().safe() });
type Notification = z.infer<typeof notificationSchema> & { read: boolean };

/** Only same-origin app paths are navigation targets, including when URL parsers normalize slashes. */
export function notificationDestination(actionUrl?: string | null): string | undefined {
  if (!actionUrl || !actionUrl.startsWith("/") || actionUrl.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(actionUrl)) return undefined;
  if (/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(actionUrl)) return undefined;
  try {
    const url = new URL(actionUrl, "https://nexion.invalid");
    if (url.origin !== "https://nexion.invalid") return undefined;
    if (url.pathname === "/matches/today") url.pathname = "/matches";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return undefined; }
}

function notificationPresentation(type: string) {
  switch (type) {
    case "NEW_MATCH": return { label: "New match", icon: UsersRound };
    case "CONNECTION_REQUEST": return { label: "Connection request", icon: UsersRound };
    case "CONNECTION_ACCEPTED": return { label: "Connection accepted", icon: UsersRound };
    case "OPPORTUNITY_MATCH": return { label: "Opportunity", icon: BriefcaseBusiness };
    case "CIRCLE_ACTIVITY": return { label: "Circle activity", icon: UsersRound };
    case "EVENT_REMINDER": return { label: "Event", icon: CalendarDays };
    case "CONSTELLATION_INVITE": return { label: "Constellation", icon: UsersRound };
    case "AI_RECOMMENDATION": return { label: "Recommendation", icon: Sparkles };
    default: return { label: "Update", icon: Bell };
  }
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof NexusApiError ? cause.message : fallback;
}

export function NotificationsExperience() {
  const [items, setItems] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [readFilter, setReadFilter] = useState<ReadFilter>("all");
  const [category, setCategory] = useState<Category>("all");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [moreError, setMoreError] = useState("");
  const [actionError, setActionError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [marking, setMarking] = useState(false);
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [updatesAvailable, setUpdatesAvailable] = useState(false);
  const mounted = useRef(false);
  const reading = useRef(false);
  const requestVersion = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const itemMutations = useRef(new Map<string, Promise<void>>());
  const markAllLock = useRef(false);
  const mutationVersion = useRef(0);
  const latestGlobalSuccess = useRef(0);
  const externalUpdateVersion = useRef(0);
  const ownNotificationEvent = useRef(false);

  useEffect(() => {
    mounted.current = true;
    function handleExternalChange() {
      if (ownNotificationEvent.current) return;
      externalUpdateVersion.current += 1;
      setUpdatesAvailable(true);
    }
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, handleExternalChange);
    return () => {
      mounted.current = false;
      readController.current?.abort();
      window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, handleExternalChange);
    };
  }, []);

  function dispatchConfirmedChange() {
    ownNotificationEvent.current = true;
    try { dispatchNotificationsChanged(); }
    finally { ownNotificationEvent.current = false; }
  }

  const loadPage = useCallback(async (cursor: string | null = null) => {
    if (markAllLock.current || itemMutations.current.size) return;
    const version = ++requestVersion.current;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    reading.current = true;
    const updateVersion = externalUpdateVersion.current;
    const params = new URLSearchParams({ limit: "30", read: readFilter, category });
    if (cursor) params.set("cursor", cursor);
    try {
      const payload = await apiRequest<unknown>(`/api/notifications?${params}`, { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted || version !== requestVersion.current) return;
      const parsed = pageSchema.safeParse(payload);
      if (!parsed.success || (cursor && parsed.data.nextCursor === cursor)) throw new Error("Invalid notification page");
      const page = parsed.data;
      const notifications = page.notifications.map((item) => ({ ...item, read: item.readAt !== null }));
      setItems((current) => cursor
        ? [...current, ...notifications.filter((item) => !current.some((existing) => existing.id === item.id))]
        : notifications);
      setUnreadCount(page.unreadCount);
      setNextCursor(page.nextCursor);
      if (!cursor) setUpdatesAvailable(externalUpdateVersion.current > updateVersion);
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted || version !== requestVersion.current) return;
      const message = errorMessage(cause, "Notifications could not be loaded. Please try again.");
      if (cursor) setMoreError(message); else setLoadError(message);
    } finally {
      if (mounted.current && !controller.signal.aborted && version === requestVersion.current) {
        reading.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [readFilter, category]);

  useEffect(() => {
    let active = true;
    // Queue the external read after the effect probe so a discarded StrictMode
    // mount does not start a duplicate request or update loading state.
    void Promise.resolve().then(() => { if (active) return loadPage(); });
    return () => { active = false; readController.current?.abort(); };
  }, [loadPage]);

  function refresh() {
    if (markAllLock.current || itemMutations.current.size || reading.current) return;
    setLoading(true);
    setLoadError("");
    setMoreError("");
    void loadPage();
  }

  function loadMore() {
    if (!nextCursor || reading.current || markAllLock.current || itemMutations.current.size) return;
    setLoadingMore(true);
    setMoreError("");
    void loadPage(nextCursor);
  }

  async function markAll() {
    if (markAllLock.current || reading.current || (!unreadCount && !itemMutations.current.size)) return;
    markAllLock.current = true;
    setMarking(true);
    setActionError("");
    setAnnouncement("");
    try {
      // A global write must settle after every earlier per-item write, including failures.
      await Promise.allSettled([...itemMutations.current.values()]);
      const version = ++mutationVersion.current;
      const payload = await apiRequest<unknown>("/api/notifications", { method: "PATCH", body: JSON.stringify({ all: true }) });
      if (!mutationSchema.safeParse(payload).success) throw new Error("Unconfirmed notification update");
      latestGlobalSuccess.current = version;
      if (mounted.current) {
        setItems((current) => current.map((item) => ({ ...item, read: true })));
        setUnreadCount(0);
        if (readFilter === "unread") setNextCursor(null);
        setActionError("");
        setAnnouncement("All notifications marked as read.");
      }
      dispatchConfirmedChange();
    } catch (cause: unknown) {
      if (mounted.current) setActionError(errorMessage(cause, "Notifications could not be updated."));
    } finally {
      markAllLock.current = false;
      if (mounted.current) setMarking(false);
    }
  }

  function setRead(id: string, read: boolean) {
    const target = items.find((item) => item.id === id);
    if (markAllLock.current || reading.current || itemMutations.current.has(id) || !target || target.read === read) return;
    const version = ++mutationVersion.current;
    const unreadDelta = read ? -1 : 1;
    setActionError("");
    setAnnouncement("");
    setItems((current) => current.map((item) => item.id === id ? { ...item, read } : item));
    setUnreadCount((count) => count === null ? null : Math.max(0, count + unreadDelta));
    setPendingIds((current) => [...current, id]);
    // Do not cancel a persisted user action on navigation; the header still needs its success event.
    const mutation = apiRequest<unknown>("/api/notifications", { method: "PATCH", body: JSON.stringify(read ? { ids: [id] } : { ids: [id], read: false }) })
      .then((payload) => {
        const parsed = mutationSchema.safeParse(payload);
        if (!parsed.success) throw new Error("Unconfirmed notification update");
        if (mounted.current) {
          if (!parsed.data.updated) {
            // Another session or a visibility change may have handled this record.
            // Do not present a locally adjusted count as a verified server count.
            setUnreadCount(null);
            setUpdatesAvailable(true);
            setAnnouncement("This update changed elsewhere. Refresh to synchronize your inbox.");
          } else setAnnouncement(`Notification marked as ${read ? "read" : "unread"}.`);
        }
        dispatchConfirmedChange();
      })
      .catch((cause: unknown) => {
        if (!mounted.current || latestGlobalSuccess.current >= version) return;
        setItems((current) => current.map((item) => item.id === id ? { ...item, read: target.read } : item));
        setUnreadCount((count) => count === null ? null : Math.max(0, count - unreadDelta));
        setActionError(errorMessage(cause, `This notification could not be marked as ${read ? "read" : "unread"}.`));
      })
      .finally(() => {
        itemMutations.current.delete(id);
        if (mounted.current) setPendingIds((current) => current.filter((pendingId) => pendingId !== id));
      });
    itemMutations.current.set(id, mutation);
  }

  function changeFilters(nextRead: ReadFilter, nextCategory: Category) {
    if (markAllLock.current || itemMutations.current.size || (nextRead === readFilter && nextCategory === category)) return;
    reading.current = true;
    setLoading(true);
    setLoadError("");
    setMoreError("");
    setActionError("");
    setAnnouncement("");
    setReadFilter(nextRead);
    setCategory(nextCategory);
  }

  const mutationBusy = marking || pendingIds.length > 0;
  const visibleItems = readFilter === "unread" ? items.filter((item) => !item.read || pendingIds.includes(item.id)) : items;
  const filtered = readFilter !== "all" || category !== "all";

  return <div className={styles.root}>
    <header className={styles.heading}>
      <div><h1>Notifications</h1><p>Stay close to the people and opportunities that matter.</p></div>
      <Link className={styles.settings} href="/settings?tab=notifications#notifications"><Settings2 size={15} aria-hidden="true" /> Email preferences</Link>
    </header>
    {actionError ? <div className={styles.error} role="alert">{actionError}</div> : null}
    <span className={styles.srOnly} role="status" aria-live="polite">{announcement}</span>
    <section className={styles.workspace} aria-label="Notification inbox">
      <div className={styles.toolbar}>
        <div className={styles.filters} role="group" aria-label="Notification read status">
          <button type="button" aria-pressed={readFilter === "all"} disabled={mutationBusy} onClick={() => changeFilters("all", category)}>All</button>
          <button type="button" aria-pressed={readFilter === "unread"} disabled={mutationBusy} onClick={() => changeFilters("unread", category)}>Unread{unreadCount !== null ? <> <span>{unreadCount}</span></> : null}</button>
        </div>
        <label className={styles.category}><span className={styles.srOnly}>Notification category</span><select value={category} disabled={mutationBusy} onChange={(event) => changeFilters(readFilter, event.target.value as Category)}>{categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <button className={styles.iconButton} type="button" aria-label="Refresh notifications" title="Refresh notifications" disabled={loading || loadingMore || mutationBusy} onClick={refresh}><RefreshCw size={16} aria-hidden="true" /></button>
      </div>
      {updatesAvailable ? <div className={styles.updates} role="status"><span>Updates available</span><button type="button" disabled={loading || loadingMore || mutationBusy} onClick={refresh}>Refresh inbox</button></div> : null}
      <div className={styles.summary}>
        <div><h2>{readFilter === "unread" ? "Unread notifications" : "All notifications"}</h2><span>Newest first</span></div>
        <button className={styles.markAll} type="button" disabled={marking || loading || loadingMore || (!unreadCount && !pendingIds.length)} onClick={() => void markAll()}><CheckCheck size={15} aria-hidden="true" />{marking ? "Marking…" : "Mark all read"}</button>
      </div>
      {loading ? <div className={styles.state} role="status"><span className={styles.spinner} aria-hidden="true" /><p>Loading notifications…</p></div>
        : loadError ? <div className={styles.state}><BellOff size={27} aria-hidden="true" /><h2>Notifications are unavailable.</h2><p role="alert">{loadError}</p><button className={styles.secondary} type="button" onClick={refresh}>Try again</button></div>
          : visibleItems.length ? <ul className={styles.list}>{visibleItems.map((item) => {
            const destination = notificationDestination(item.actionUrl);
            const presentation = notificationPresentation(item.type);
            const Icon = presentation.icon;
            const date = new Date(item.createdAt);
            const content = <><div className={styles.title}><strong>{item.title}</strong>{!item.read ? <span className={styles.unreadDot} aria-label="Unread" /> : null}</div><p className={styles.body}>{item.body}</p><div className={styles.meta}><span>{presentation.label}</span><time dateTime={item.createdAt} title={date.toLocaleString("en", { dateStyle: "long", timeStyle: "short" })}>{date.toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></div></>;
            return <li key={item.id} className={`${styles.row} ${!item.read ? styles.unread : ""}`} data-read={item.read ? "true" : "false"}>
              <span className={styles.kind}><Icon size={19} aria-hidden="true" /></span>
              {destination ? <Link className={styles.content} href={destination} onClick={() => setRead(item.id, true)}>{content}</Link> : <div className={styles.content}>{content}</div>}
              <button className={styles.readButton} type="button" disabled={marking || pendingIds.includes(item.id) || loadingMore} aria-label={`Mark “${item.title}” as ${item.read ? "unread" : "read"}`} title={`Mark as ${item.read ? "unread" : "read"}`} onClick={() => setRead(item.id, !item.read)}>{item.read ? <Circle size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}</button>
            </li>;
          })}</ul>
            : <div className={styles.state}>{readFilter === "unread" ? <MailOpen size={29} aria-hidden="true" /> : <Bell size={29} aria-hidden="true" />}<h2>{readFilter === "unread" ? nextCursor ? "No unread updates on this page." : "You’re all caught up." : filtered ? "No updates in this category." : "Nothing needs your attention."}</h2><p>{readFilter === "unread" ? nextCursor ? "Load more to check earlier updates, or return to All." : "No unread notifications in this view. You can still find earlier updates under All." : "Connection requests, replies, and relevant opportunities will appear here."}</p>{filtered ? <button className={styles.secondary} type="button" disabled={mutationBusy} onClick={() => changeFilters("all", "all")}>Show all notifications</button> : null}</div>}
      {!loading && !loadError && (visibleItems.length > 0 || nextCursor) ? <footer className={styles.footer}>
        <span>{visibleItems.length} notification{visibleItems.length === 1 ? "" : "s"} shown</span>
        {nextCursor ? <button className={styles.loadMore} type="button" disabled={loadingMore || mutationBusy} onClick={loadMore}>{loadingMore ? "Loading…" : moreError ? "Try loading more" : "Load more"}</button> : <span>You’re up to date</span>}
        {moreError ? <p className={styles.moreError} role="alert">{moreError}</p> : null}
      </footer> : null}
    </section>
    <p className={styles.note}><Bell size={13} aria-hidden="true" /><span>Opening an update marks it as read. Mark it unread to come back to it later.</span></p>
  </div>;
}
