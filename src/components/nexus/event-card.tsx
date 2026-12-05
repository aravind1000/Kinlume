"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Clock3, LoaderCircle, MapPin, UsersRound } from "lucide-react";
import { apiRequest } from "./api-client";
import type { EventSummary } from "./types";
import { Button } from "./ui";
import styles from "./event-card.module.css";

export function EventCard({ event, onRsvpChange }: { event: EventSummary; onRsvpChange?: (status: string) => void }) {
  const initialStatus = event.rsvpStatus ?? (event.attending ? "RSVP" : "");
  const [savedStatus, setSavedStatus] = useState({ source: initialStatus, value: initialStatus });
  const status = savedStatus.source === initialStatus ? savedStatus.value : initialStatus;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const attending = status === "RSVP" || status === "ATTENDING";
  const waitlisted = status === "WAITLISTED";
  const [now] = useState(() => Date.now());
  const past = Boolean(event.startsAt && Date.parse(event.startsAt) <= now);
  const full = waitlisted || (event.isFull ?? (!event.unlimited && event.attendees >= event.capacity));
  const href = `/events/${encodeURIComponent(event.id)}`;

  async function rsvp() {
    if (request.current || attending || waitlisted || event.owner || event.cancelledAt || (event.startsAt && Date.parse(event.startsAt) <= Date.now())) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError("");
    try {
      const payload = await apiRequest<{ attendee?: { eventId?: string; status?: string } }>(`/api/events/${encodeURIComponent(event.id)}/rsvp`, { method: "POST", body: JSON.stringify({ status: "RSVP" }), signal: controller.signal });
      if (controller.signal.aborted) return;
      const next = payload?.attendee?.status;
      if (payload?.attendee?.eventId !== event.id || !next || !["RSVP", "ATTENDING", "WAITLISTED"].includes(next)) throw new Error("We couldn’t confirm your RSVP. Open the event to check your status.");
      setSavedStatus({ source: initialStatus, value: next }); onRsvpChange?.(next);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not save your RSVP.");
    } finally {
      if (!controller.signal.aborted) { request.current = null; setBusy(false); }
    }
  }

  return <article className={`event-card ${styles.card}`}>
    <div className={styles.date} aria-hidden="true"><span>{event.month}</span><strong>{event.day}</strong></div>
    <div className={styles.content}>
      <div className={styles.eyebrow}><span>{event.mode === "Offline" ? "In person" : event.mode}</span>{event.cancelledAt ? <span>Cancelled</span> : past ? <span>Past event</span> : event.owner ? <span>You are hosting</span> : full && !attending && !waitlisted ? <span>Waitlist available</span> : null}</div>
      <h3><Link href={href}>{event.title}</Link></h3>
      <p className={styles.host}>Hosted by {event.organizer}</p>
      <div className={styles.meta}>
        <span><Clock3 size={13} aria-hidden="true" />{event.startsAt ? <time dateTime={event.startsAt}>{new Date(event.startsAt).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" })} · {event.time}</time> : event.time}</span>
        <span><MapPin size={13} aria-hidden="true" />{event.location}</span>
        <span><UsersRound size={13} aria-hidden="true" />{event.attendees} going{typeof event.availableSpots === "number" && !full && !past && !event.cancelledAt ? ` · ${event.availableSpots} spots left` : ""}</span>
      </div>
      {event.tags.length ? <div className={styles.tags} aria-label="Topics">{event.tags.slice(0, 3).map((tag) => <span key={tag}>{tag}</span>)}</div> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </div>
    <footer className={styles.actions}>
      {!event.owner && !past && !event.cancelledAt ? <Button type="button" variant={attending || waitlisted ? "quiet" : "primary"} onClick={() => void rsvp()} disabled={attending || waitlisted || busy}>{busy ? <><LoaderCircle size={14} className="spin" aria-hidden="true" /> Saving…</> : attending ? <><Check size={14} aria-hidden="true" /> You&apos;re going</> : waitlisted ? "On waiting list" : "RSVP"}</Button> : null}
      <Link className="button button-secondary" href={href}>{event.owner ? "Manage event" : "View event"}</Link>
    </footer>
  </article>;
}
