import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Bookmark, CalendarDays, Check, Compass, Sparkles } from "lucide-react";
import styles from "./home-overview.module.css";
import { LoadingState } from "./ui";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function hasActiveItems(value: unknown) {
  return Array.isArray(value) && value.some((item) => !record(item).status || record(item).status === "ACTIVE");
}

export function profileChecklist(payload: unknown) {
  const user = record(record(payload).user);
  const profile = record(user.profile);
  const hasText = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  return [
    { label: "Introduce yourself", detail: "Add a headline that tells people what you do.", done: hasText(profile.headline) },
    { label: "Choose your current focus", detail: "Tell us what you want to move forward.", done: hasText(profile.currentFocus) },
    { label: "Share your skills", detail: "Make your strengths easy to discover.", done: hasActiveItems(user.skills) },
    { label: "Set a meaningful goal", detail: "Give your introductions a clear direction.", done: hasActiveItems(user.goals) },
    { label: "Add a need or an offer", detail: "Let people know how you can help each other.", done: hasActiveItems(user.needs) || hasActiveItems(user.offers) },
  ];
}

export function HomeOverview({ profile, events, eventsUnavailable, eventsPending = false }: { profile: unknown; events: unknown; eventsUnavailable: boolean; eventsPending?: boolean }) {
  const [now] = useState(Date.now);
  const checklist = profileChecklist(profile);
  const completed = checklist.filter((item) => item.done).length;
  const pending = checklist.filter((item) => !item.done);
  const eventRows = record(events).events;
  const upcoming = (Array.isArray(eventRows) ? eventRows : []).flatMap((item) => {
    const event = record(item);
    if (typeof event.id !== "string" || typeof event.title !== "string" || typeof event.startsAt !== "string") return [];
    const startsAt = new Date(event.startsAt);
    if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() < now || event.cancelledAt) return [];
    const attendees = Array.isArray(event.attendees) ? event.attendees : [];
    const status = record(attendees[0]).status;
    return [{ id: event.id, title: event.title, startsAt, waitlisted: status === "WAITLISTED" }];
  }).slice(0, 3);

  return <section className={styles.overview} aria-label="Your next steps">
    <article className={styles.progressCard}>
      <div className={styles.cardHeading}>
        <span className={styles.icon}><Sparkles size={17} aria-hidden="true" /></span>
        <h2>Your next move</h2>
        <span className={styles.count}>{completed}/{checklist.length}</span>
      </div>
      <progress className={styles.progress} value={completed} max={checklist.length} aria-label="Profile signals completed" />
      {pending.length ? <>
        <p className={styles.description}>A little more context helps the right people find you.</p>
        <div className={styles.checklist}>
          {pending.slice(0, 2).map((item) => <Link href="/profile/edit" key={item.label}>
            <span className={styles.checkCircle} aria-hidden="true" />
            <span><strong>{item.label}</strong><small>{item.detail}</small></span>
            <ArrowRight size={15} aria-hidden="true" />
          </Link>)}
        </div>
      </> : <div className={styles.complete}>
        <Check size={16} aria-hidden="true" />
        <div><strong>You’re ready to make a connection.</strong><p>All five profile signals are in place. Keep them current as your goals evolve.</p></div>
      </div>}
      <div className={styles.shortcuts}>
        <Link href="/discover"><Compass size={15} aria-hidden="true" /><span>Discover people</span></Link>
        <Link href="/matches?view=saved"><Bookmark size={15} aria-hidden="true" /><span>Saved people</span></Link>
      </div>
    </article>
    <article className={styles.agendaCard}>
      <div className={styles.cardHeading}>
        <span className={styles.icon}><CalendarDays size={17} aria-hidden="true" /></span>
        <h2>Your upcoming events</h2>
      </div>
      {eventsPending ? <div className={styles.eventState}><LoadingState label="Loading your upcoming events…" /></div> : eventsUnavailable ? <p className={styles.empty}>Your calendar couldn’t load. Open Events to try again.</p> : upcoming.length ? <div className={styles.agenda}>
        {upcoming.map((event) => <Link href={`/events/${encodeURIComponent(event.id)}`} key={event.id}>
          <time dateTime={event.startsAt.toISOString()}><strong>{event.startsAt.getDate()}</strong><span>{event.startsAt.toLocaleDateString("en", { month: "short" })}</span></time>
          <span><strong>{event.title}</strong><small>{event.startsAt.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" })}{event.waitlisted ? " · Waitlisted" : " · On your calendar"}</small></span>
          <ArrowRight size={15} aria-hidden="true" />
        </Link>)}
      </div> : <p className={styles.empty}>An interesting room can change your week. Find an event and join the conversation.</p>}
      <Link href="/events" className={styles.eventsLink}>Explore events <ArrowRight size={15} aria-hidden="true" /></Link>
    </article>
  </section>;
}
