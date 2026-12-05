"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CalendarDays, CalendarPlus, Check, Clock3, ExternalLink, MapPin, MessageCircle, Pencil, Search, Share2, ShieldCheck, Users, Video } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button, EmptyState, LoadingState } from "./ui";
import { EventEditor, type EditableEvent } from "./resource-editors";
import { buildEventCalendar, eventCalendarFilename } from "./event-calendar";
import { ResourceDialog } from "./resource-dialog";
import styles from "./event-detail.module.css";

type EventPerson = { id: string; profile?: { firstName?: string | null; lastName?: string | null; headline?: string | null; avatarUrl?: string | null } | null };
type EventDetailData = EditableEvent & { viewerStatus?: string | null; owner: boolean; cancelledAt?: string | null; organizer?: EventPerson | null; circle?: { id: string; name: string } | null; conversation?: { id: string } | null; _count: { attendees: number }; attendees: { id: string; user: EventPerson }[]; attendeesTruncated?: boolean; availableSpots?: number | null; isFull?: boolean };
function record(value: unknown): Record<string, unknown> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function text(value: unknown) { return typeof value === "string" ? value : null; }
function validDate(value: unknown): value is string { return typeof value === "string" && Number.isFinite(new Date(value).getTime()); }
function parsePerson(value: unknown): EventPerson | null {
  const person = record(value); if (!person || typeof person.id !== "string") return null;
  const profile = record(person.profile);
  return { id: person.id, profile: profile ? { firstName: text(profile.firstName), lastName: text(profile.lastName), headline: text(profile.headline), avatarUrl: text(profile.avatarUrl) } : null };
}
function parseEvent(value: unknown, id: string): EventDetailData {
  const event = record(value); const counts = record(event?._count);
  if (!event || event.id !== id || typeof event.title !== "string" || typeof event.description !== "string" || !validDate(event.startsAt)
    || typeof event.timezone !== "string" || !["ONLINE", "OFFLINE", "HYBRID"].includes(String(event.mode)) || typeof event.owner !== "boolean"
    || typeof counts?.attendees !== "number" || !Number.isInteger(counts.attendees) || counts.attendees < 0 || !Array.isArray(event.attendees)) throw new Error("Unconfirmed event details.");
  const attendees = event.attendees.map((value) => { const attendee = record(value); const user = parsePerson(attendee?.user); if (!attendee || typeof attendee.id !== "string" || !user) throw new Error("Invalid attendee details."); return { id: attendee.id, user }; });
  if (event.availableSpots !== undefined && event.availableSpots !== null && (typeof event.availableSpots !== "number" || !Number.isInteger(event.availableSpots) || event.availableSpots < 0)) throw new Error("Invalid availability.");
  if (event.isFull !== undefined && typeof event.isFull !== "boolean") throw new Error("Invalid availability.");
  const circle = record(event.circle); const conversation = record(event.conversation);
  return { id, title: event.title, description: event.description, startsAt: event.startsAt, endsAt: validDate(event.endsAt) ? event.endsAt : null, timezone: event.timezone, mode: String(event.mode), owner: event.owner,
    location: text(event.location), meetingUrl: text(event.meetingUrl), cancelledAt: validDate(event.cancelledAt) ? event.cancelledAt : null, capacity: typeof event.capacity === "number" && Number.isInteger(event.capacity) && event.capacity > 0 ? event.capacity : null,
    tags: Array.isArray(event.tags) ? [...new Set(event.tags.filter((tag): tag is string => typeof tag === "string"))] : [], viewerStatus: text(event.viewerStatus), organizer: parsePerson(event.organizer),
    circle: circle && typeof circle.id === "string" && typeof circle.name === "string" ? { id: circle.id, name: circle.name } : null,
    conversation: conversation && typeof conversation.id === "string" ? { id: conversation.id } : null, _count: { attendees: counts.attendees }, attendees, attendeesTruncated: event.attendeesTruncated === true, availableSpots: typeof event.availableSpots === "number" ? event.availableSpots : event.availableSpots === null ? null : undefined, isFull: typeof event.isFull === "boolean" ? event.isFull : undefined };
}
function message(error: unknown, fallback: string) { return error instanceof NexusApiError ? error.message : fallback; }
function personName(person?: EventPerson | null) { return [person?.profile?.firstName, person?.profile?.lastName].filter(Boolean).join(" ").trim(); }
function formatDate(value: string, timezone: string, options: Intl.DateTimeFormatOptions) {
  try { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: timezone }).format(new Date(value)); }
  catch { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(value)); }
}
function safeMeetingUrl(value?: string | null) { try { const url = new URL(value || ""); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; } }
function PersonRow({ person, organizer = false }: { person: EventPerson; organizer?: boolean }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const name = personName(person); const label = name || "Kinlume member"; const photo = person.profile?.avatarUrl || undefined;
  const content = <><Avatar name={label} initials={name ? name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() : "NM"} src={failedPhoto === photo ? undefined : photo} size="sm" accent="blue" onPhotoError={() => setFailedPhoto(photo ?? null)} /><span><strong>{label}</strong><small>{organizer ? "Event organizer" : person.profile?.headline || (name ? "Confirmed attendee" : "Profile details are private")}</small></span>{name ? <ExternalLink size={13} aria-hidden="true" /> : null}</>;
  return name ? <Link className={styles.person} href={`/profile/${encodeURIComponent(person.id)}`}>{content}</Link> : <div className={styles.person}>{content}</div>;
}

export function EventDetail({ eventId }: { eventId: string }) { return <EventDetailContent key={eventId} eventId={eventId} />; }

function EventDetailContent({ eventId }: { eventId: string }) {
  const [now, setNow] = useState(() => Date.now());
  const [displayTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [event, setEvent] = useState<EventDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [editing, setEditing] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [attendeeQuery, setAttendeeQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const endpoint = `/api/events/${encodeURIComponent(eventId)}`;
  const mutation = useRef<AbortController | null>(null); const shareTask = useRef<AbortController | null>(null); const revision = useRef(0);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => () => { mutation.current?.abort(); shareTask.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController(); const version = ++revision.current;
    apiRequest<unknown>(endpoint, { signal: controller.signal }).then((payload) => { const next = parseEvent(record(payload)?.event, eventId); if (!controller.signal.aborted && version === revision.current) { setEvent(next); setLoadError(""); setLoading(false); } }).catch((requestError: unknown) => {
      if (controller.signal.aborted || version !== revision.current) return;
      if (requestError instanceof NexusApiError && [401, 403, 404].includes(requestError.status)) { setEvent(null); mutation.current?.abort(); mutation.current = null; setBusy(false); setEditing(false); setConfirmCancel(false); }
      setLoadError(message(requestError, "Event could not be loaded.")); setLoading(false);
    });
    return () => controller.abort();
  }, [endpoint, eventId, refresh]);

  function reload() { revision.current += 1; setLoading(true); setLoadError(""); setRefresh((value) => value + 1); }
  function handleDenied(requestError: unknown) { if (requestError instanceof NexusApiError && [401, 403, 404].includes(requestError.status)) { revision.current += 1; setEvent(null); setLoadError(requestError.message); setLoading(false); setEditing(false); setConfirmCancel(false); } }

  async function rsvp(status: "RSVP" | "CANCELLED") {
    if (mutation.current || !event || event.cancelledAt || new Date(event.startsAt).getTime() <= Date.now()) return;
    const controller = new AbortController(); mutation.current = controller;
    setBusy(true); setError(""); setNotice("");
    try {
      const attendee = record(record(await apiRequest<unknown>(`${endpoint}/rsvp`, { method: "POST", body: JSON.stringify({ status }), signal: controller.signal }))?.attendee);
      if (!attendee || attendee.eventId !== eventId || (status === "CANCELLED" ? attendee.status !== "CANCELLED" : !["RSVP", "WAITLISTED"].includes(String(attendee.status)))) throw new Error("Unconfirmed RSVP.");
      if (controller.signal.aborted) return;
      const confirmedStatus = String(attendee.status);
      setEvent((current) => current ? { ...current, viewerStatus: confirmedStatus, ...(confirmedStatus !== "RSVP" ? { conversation: null, meetingUrl: null } : {}) } : current);
      setNotice(attendee.status === "WAITLISTED" ? "This event is full. You are on the waiting list; a place has not been confirmed." : attendee.status === "RSVP" ? "Your place is confirmed." : "Your RSVP has been cancelled.");
      reload();
    } catch (requestError: unknown) { if (!controller.signal.aborted) { handleDenied(requestError); setError(message(requestError, "Your RSVP could not be confirmed. Please retry.")); } }
    finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function cancel() {
    if (mutation.current || !event?.owner) return;
    const controller = new AbortController(); mutation.current = controller;
    setBusy(true); setError("");
    try {
      const cancelled = record(record(await apiRequest<unknown>(endpoint, { method: "DELETE", signal: controller.signal }))?.event);
      if (cancelled?.id !== eventId || !validDate(cancelled.cancelledAt)) throw new Error("Unconfirmed cancellation.");
      if (controller.signal.aborted) return;
      const cancelledAt = cancelled.cancelledAt;
      setEvent((current) => current ? { ...current, cancelledAt, conversation: null, meetingUrl: null, attendees: [], _count: { attendees: 0 } } : current);
      setConfirmCancel(false); reload(); setNotice("Event cancelled. Registered attendees have been notified.");
    } catch (requestError: unknown) { if (!controller.signal.aborted) { handleDenied(requestError); setError(message(requestError, "Event cancellation could not be confirmed. Please retry.")); } }
    finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  function downloadCalendar() {
    if (!event || event.cancelledAt) return;
    setError("");
    try {
      const content = buildEventCalendar(event, window.location.origin);
      const objectUrl = URL.createObjectURL(new Blob([content], { type: "text/calendar;charset=utf-8" }));
      const link = document.createElement("a"); link.href = objectUrl; link.download = eventCalendarFilename(event.title);
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      setNotice("Calendar file downloaded. Open it in your calendar app; future changes will not sync automatically.");
    } catch { setError("The calendar file could not be downloaded. Please try again."); }
  }
  async function shareEvent() {
    if (!event || shareTask.current) return;
    const controller = new AbortController(); shareTask.current = controller; setSharing(true);
    const url = new URL(`/events/${encodeURIComponent(event.id)}`, window.location.origin).href;
    setError(""); setNotice(""); setShareUrl("");
    try {
    if (navigator.share) {
      try { await navigator.share({ title: event.title, url }); return; }
      catch (shareError) { if (controller.signal.aborted || (shareError instanceof Error && shareError.name === "AbortError")) return; }
    }
    if (controller.signal.aborted) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(url); if (!controller.signal.aborted) setNotice("Event link copied. Meeting details stay private to confirmed attendees.");
    } catch { if (!controller.signal.aborted) { setShareUrl(url); setNotice("Copy the event link below to share it."); } }
    } finally { if (shareTask.current === controller) { shareTask.current = null; if (!controller.signal.aborted) setSharing(false); } }
  }
  if (!event && loading) return <div className={`event-detail-page ${styles.page}`}><LoadingState label="Loading event…" /></div>;
  if (!event) return <div className={`event-detail-page ${styles.page}`}><Link className={styles.back} href="/events"><ArrowLeft size={14} />All events</Link><EmptyState title="Event unavailable" description={loadError || "This event is unavailable."} action={<Button onClick={reload}>Try again</Button>} /></div>;
  const attending = ["RSVP", "ATTENDING"].includes(event.viewerStatus || "");
  const waiting = event.viewerStatus === "WAITLISTED";
  const upcoming = !event.cancelledAt && new Date(event.startsAt).getTime() > now;
  const meetingUrl = !event.cancelledAt && (event.owner || attending) ? safeMeetingUrl(event.meetingUrl) : null;
  const conversation = !event.cancelledAt && (event.owner || attending) ? event.conversation : null;
  const mode = event.mode === "ONLINE" ? "Online" : event.mode === "OFFLINE" ? "In person" : "Hybrid";
  const date = formatDate(event.startsAt, displayTimezone, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const time = formatDate(event.startsAt, displayTimezone, { hour: "numeric", minute: "2-digit" });
  const query = attendeeQuery.trim().toLocaleLowerCase(); const people = event.attendees.filter(({ user }) => !query || `${personName(user)} ${user.profile?.headline || ""}`.toLocaleLowerCase().includes(query));
  const longDescription = event.description.length > 650 || event.description.split("\n").length > 7;
  return <div className={`event-detail-page ${styles.page}`}>
    <Link className={styles.back} href="/events"><ArrowLeft size={14} aria-hidden="true" />All events</Link>
    {error && !confirmCancel ? <p className={styles.error} role="alert">{error}</p> : null}
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {loadError ? <div className={styles.error} role="alert"><span>{loadError} The details below may be out of date.</span><Button variant="quiet" onClick={reload}>Retry event details</Button></div> : null}
    {shareUrl ? <label className={styles.shareFallback}><span>Event link</span><input aria-label="Event link" readOnly value={shareUrl} onFocus={(focusEvent) => focusEvent.target.select()} /></label> : null}
    <section className={`event-detail-card ${styles.hero}`} aria-labelledby="event-title">
      <div className={styles.heroHeading}><div className={styles.dateStamp} aria-hidden="true"><span>{formatDate(event.startsAt, displayTimezone, { month: "short" })}</span><strong>{formatDate(event.startsAt, displayTimezone, { day: "numeric" })}</strong></div><div className={styles.heading}><div className={styles.eyebrow}><span>{mode} event</span>{event.cancelledAt ? <span className={styles.cancelled}>Cancelled</span> : !upcoming ? <span>Started</span> : event.owner ? <span>You&apos;re hosting</span> : attending ? <span><Check size={12} aria-hidden="true" />You are going</span> : waiting ? <span>Waiting list</span> : null}</div><h1 id="event-title">{event.title}</h1><p><CalendarDays size={14} aria-hidden="true" />{date} · {time} <span>(your time · {displayTimezone})</span></p></div></div>
      <div className={styles.heroActions}>{upcoming && !event.owner ? attending || waiting ? <><Button variant="secondary" disabled={busy} onClick={() => void rsvp("CANCELLED")}>{waiting ? "Leave waiting list" : "Cancel RSVP"}</Button>{waiting ? <Button disabled={busy} onClick={() => void rsvp("RSVP")}>Check for an available place</Button> : null}</> : <Button disabled={busy} onClick={() => void rsvp("RSVP")}>{busy ? "Saving…" : "RSVP"}</Button> : null}{event.owner && upcoming ? <Button disabled={busy} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" />Edit event</Button> : null}<Button variant="secondary" disabled={sharing} onClick={() => void shareEvent()}><Share2 size={14} aria-hidden="true" />Share event</Button>{!event.cancelledAt ? <Button variant="quiet" onClick={downloadCalendar}><CalendarPlus size={14} aria-hidden="true" />Add to calendar</Button> : null}</div>
      {waiting && !event.cancelledAt ? <p className={styles.context}>You&apos;re on the waiting list, not yet confirmed. We&apos;ll notify you if a place opens.</p> : null}
      {upcoming && !event.owner && !attending && !waiting && event.isFull ? <p className={styles.context}>This event is full. RSVP to join the waiting list.</p> : null}
      {event.cancelledAt ? <p className={styles.context}>This event has been cancelled. RSVPs, meeting access, and event chat are closed.</p> : !upcoming ? <p className={styles.context}>Registration has closed because this event has started.</p> : null}
      {loading ? <span className={styles.refreshing}>Refreshing event details…</span> : null}
    </section>
    <div className={styles.layout}><div className={styles.main}>
      <section className={styles.surface} aria-labelledby="event-about"><h2 id="event-about">About this event</h2><p id="event-description" className={`${styles.description}${longDescription && !expanded ? ` ${styles.descriptionCollapsed}` : ""}`}>{event.description}</p>{longDescription ? <button className={styles.textButton} type="button" aria-expanded={expanded} aria-controls="event-description" onClick={() => setExpanded((value) => !value)}>{expanded ? "Show less" : "Show more"}</button> : null}{event.tags?.length ? <div className={styles.tags}>{event.tags.map((tag) => <span key={tag}>{tag}</span>)}</div> : null}</section>
      <section className={styles.surface} aria-labelledby="event-attendees"><div className={styles.sectionHeading}><div><h2 id="event-attendees">Attendees</h2><p>{event._count.attendees} confirmed {event._count.attendees === 1 ? "attendee" : "attendees"}</p></div><Users size={18} aria-hidden="true" /></div>
        {event.attendees.length ? <><label className={styles.search}><Search size={15} aria-hidden="true" /><input aria-label="Search attendees" type="search" value={attendeeQuery} maxLength={160} onChange={(change) => setAttendeeQuery(change.target.value)} placeholder="Search attendees" /></label><p className={styles.privacyNote}>Search the attendee profiles shown below. Only shared profile details are visible.{event.attendeesTruncated ? " This preview shows up to 200 attendees." : ""}</p><div className={styles.people}>{people.length ? people.map(({ id, user }) => <PersonRow key={id} person={user} />) : <div className={styles.empty}><p>No displayed attendees match “{attendeeQuery.trim()}”.</p><button type="button" className={styles.textButton} onClick={() => setAttendeeQuery("")}>Clear search</button></div>}</div></> : <div className={styles.empty}><Users size={22} aria-hidden="true" /><p>{event._count.attendees ? "No attendee profiles are available to show." : "No confirmed attendees yet."}</p><small>{event.cancelledAt ? "This event is no longer accepting RSVPs." : event._count.attendees ? "Attendance counts and visible profiles may differ because of privacy settings." : "A focused conversation can start with just a few people."}</small></div>}
      </section>
    </div><aside className={styles.side} aria-label="Event information">
      <section className={styles.surface}><h2>Event details</h2><dl className={styles.facts}><div><Clock3 size={16} aria-hidden="true" /><dt>When</dt><dd>{date}<br />{time}{event.endsAt ? ` – ${formatDate(event.endsAt, displayTimezone, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}<small>Your time: {displayTimezone}</small><small>Organizer timezone: {event.timezone}</small></dd></div><div>{event.mode === "ONLINE" ? <Video size={16} aria-hidden="true" /> : <MapPin size={16} aria-hidden="true" />}<dt>Where</dt><dd>{event.location || (event.mode === "ONLINE" ? "Online event" : "Venue to be announced")}<small>{mode}</small></dd></div><div><Users size={16} aria-hidden="true" /><dt>Attendance</dt><dd>{event._count.attendees} attending<small>{event.capacity ? `${event.capacity} total places` : "No attendance limit"}</small>{upcoming && typeof event.availableSpots === "number" ? <small>{event.availableSpots === 0 ? "Full · waiting list available" : `${event.availableSpots} ${event.availableSpots === 1 ? "place" : "places"} available`}</small> : null}</dd></div></dl>
        {meetingUrl ? <a className={`button button-primary ${styles.wideAction}`} href={meetingUrl} target="_blank" rel="noopener noreferrer"><Video size={15} aria-hidden="true" />Join online meeting</a> : !event.cancelledAt && event.mode !== "OFFLINE" ? <p className={styles.privacyNote}><ShieldCheck size={15} aria-hidden="true" />{!attending && !event.owner ? "The meeting link is shared with confirmed attendees." : "The organizer has not shared a meeting link yet."}</p> : null}
        {conversation ? <Link className={`button button-secondary ${styles.wideAction}`} href={`/messages/${encodeURIComponent(conversation.id)}`}><MessageCircle size={15} aria-hidden="true" />Event conversation</Link> : null}
      </section>
      {event.organizer || event.circle ? <section className={styles.surface}><h2>Hosted by</h2>{event.organizer ? <PersonRow person={event.organizer} organizer /> : null}{event.circle ? <Link className={styles.circleLink} href={`/circles/${encodeURIComponent(event.circle.id)}`}>{event.circle.name}<span>View Circle<ExternalLink size={12} aria-hidden="true" /></span></Link> : null}</section> : null}
      {event.owner && !event.cancelledAt ? <section className={`${styles.surface} ${styles.manage}`}><h2>Manage event</h2><p>Keep attendees informed if your plans change.</p><Button variant="quiet" disabled={busy} onClick={() => { setError(""); setConfirmCancel(true); }}>Cancel event</Button></section> : null}
    </aside></div>
    {confirmCancel ? <ResourceDialog title="Cancel event?" description="Cancel this event and notify all registered attendees? This closes RSVPs, meeting access, and event chat." busy={busy} onClose={() => { setConfirmCancel(false); setError(""); }}><div className={styles.cancelDialog}>{error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button variant="quiet" disabled={busy} onClick={() => { setConfirmCancel(false); setError(""); }}>Keep event</Button><Button variant="danger" disabled={busy} onClick={() => void cancel()}>{busy ? "Cancelling…" : "Confirm cancellation"}</Button></footer></div></ResourceDialog> : null}
    {editing ? <EventEditor event={event} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setNotice("Event updated. Registered attendees have been notified."); reload(); }} /> : null}
  </div>;
}
