"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarDays, Globe2, LoaderCircle, Plus, Search, X } from "lucide-react";
import { apiRequest } from "./api-client";
import { adaptEvents } from "./data-adapters";
import { EventCard } from "./event-card";
import { CreateEventDialog } from "./event-create-dialog";
import type { EventSummary } from "./types";
import { Button, EmptyState, LoadingState } from "./ui";
import styles from "./events-explorer.module.css";

const collections = [
  { value: "recommended", label: "Upcoming", title: "Find your next gathering", description: "Conversations, workshops, and meetups worth making time for." },
  { value: "attending", label: "Attending", title: "Your upcoming events", description: "Confirmed RSVPs and waiting lists, all in one place." },
  { value: "hosting", label: "Hosting", title: "Events you organize", description: "Manage details, attendance, and conversations with your guests." },
  { value: "past", label: "Past events", title: "Your event history", description: "Revisit the gatherings you organized or signed up for." },
] as const;
type DateFilter = "all" | "this-week" | "this-month";

export function eventDateBounds(filter: DateFilter, now = new Date()): { from?: string; to?: string } {
  if (filter === "all") return {};
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = filter === "this-month" ? new Date(now.getFullYear(), now.getMonth() + 1, 1) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + (7 - ((now.getDay() + 6) % 7)));
  return { from: from.toISOString(), to: to.toISOString() };
}

export function parseEventPage(payload: unknown): { items: EventSummary[]; nextCursor: string | null } {
  if (!payload || typeof payload !== "object" || !("events" in payload) || !Array.isArray(payload.events) || payload.events.some((event: unknown) => !event || typeof event !== "object" || !("id" in event) || typeof event.id !== "string" || !event.id)) throw new Error("The event list could not be read. Please try again.");
  if ("nextCursor" in payload && payload.nextCursor !== null && payload.nextCursor !== undefined && (typeof payload.nextCursor !== "string" || !payload.nextCursor)) throw new Error("The event list could not be read. Please try again.");
  const unique = new Map(adaptEvents(payload).map((event) => [event.id, event]));
  return { items: [...unique.values()], nextCursor: "nextCursor" in payload && typeof payload.nextCursor === "string" ? payload.nextCursor : null };
}

export function EventsExplorer() {
  const [view, setView] = useState<(typeof collections)[number]["value"]>("recommended");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [mode, setMode] = useState("all");
  const [date, setDate] = useState<DateFilter>("all");
  const [bounds, setBounds] = useState<{ from?: string; to?: string }>({});
  const [items, setItems] = useState<EventSummary[]>([]);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const revision = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const pageRequest = useRef<AbortController | null>(null);
  const params = new URLSearchParams({ limit: "12", view });
  if (appliedQuery) params.set("q", appliedQuery);
  if (mode !== "all") params.set("mode", mode);
  if (bounds.from) params.set("from", bounds.from);
  if (bounds.to) params.set("to", bounds.to);
  const endpoint = `/api/events?${params}`;
  const collection = collections.find((item) => item.value === view)!;
  const filtered = Boolean(appliedQuery || mode !== "all" || date !== "all");

  useEffect(() => {
    const controller = new AbortController();
    const version = ++revision.current;
    apiRequest<unknown>(endpoint, { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted || version !== revision.current) return;
      const page = parseEventPage(payload);
      setItems(page.items); setNextCursor(page.nextCursor); setLive(true); setError("");
    }).catch((cause: unknown) => {
      if (controller.signal.aborted || version !== revision.current) return;
      setItems([]); setNextCursor(null); setLive(false); setError(cause instanceof Error ? cause.message : "We couldn’t load your events.");
    });
    return () => { controller.abort(); pageRequest.current?.abort(); pageRequest.current = null; };
  }, [endpoint, refresh]);

  function prepareRefresh() {
    ++revision.current; pageRequest.current?.abort(); pageRequest.current = null;
    setLive(false); setError(""); setPageError(""); setLoadingMore(false); setNextCursor(null);
  }
  function clearFilters() {
    prepareRefresh(); setQuery(""); setAppliedQuery(""); setMode("all"); setDate("all"); setBounds({}); setRefresh((value) => value + 1);
  }
  function search(event: FormEvent) { event.preventDefault(); prepareRefresh(); setAppliedQuery(query.trim()); setRefresh((value) => value + 1); }
  async function loadMore() {
    if (!nextCursor || !live || pageRequest.current) return;
    const controller = new AbortController(); pageRequest.current = controller;
    const version = revision.current; const cursor = nextCursor;
    setLoadingMore(true); setPageError("");
    try {
      const payload = await apiRequest<unknown>(`${endpoint}&cursor=${encodeURIComponent(cursor)}`, { signal: controller.signal });
      if (controller.signal.aborted || version !== revision.current) return;
      const page = parseEventPage(payload);
      setItems((current) => { const ids = new Set(current.map((item) => item.id)); return [...current, ...page.items.filter((item) => !ids.has(item.id))]; });
      setNextCursor(page.nextCursor === cursor ? null : page.nextCursor);
    } catch (cause) {
      if (!controller.signal.aborted && version === revision.current) setPageError(cause instanceof Error ? cause.message : "Could not load more events. Try again.");
    } finally {
      if (pageRequest.current === controller) pageRequest.current = null;
      if (!controller.signal.aborted && version === revision.current) setLoadingMore(false);
    }
  }
  function updateRsvp(id: string, status: string) {
    setItems((current) => current.map((item) => {
      if (item.id !== id) return item;
      const wasGoing = Boolean(item.attending || ["RSVP", "ATTENDING"].includes(item.rsvpStatus ?? ""));
      const going = ["RSVP", "ATTENDING"].includes(status);
      const change = Number(going) - Number(wasGoing);
      const availableSpots = status === "WAITLISTED" ? 0 : typeof item.availableSpots === "number" ? Math.max(0, item.availableSpots - change) : item.availableSpots;
      return { ...item, rsvpStatus: status, attending: going, attendees: Math.max(0, item.attendees + change), availableSpots, isFull: typeof availableSpots === "number" ? availableSpots === 0 : item.isFull };
    }));
  }

  return <div className={`events-page ${styles.explorer}`}>
    <header className={styles.heading}><div><h1>Events</h1><p>Meet good people around a shared interest.</p></div><Button onClick={() => setCreateOpen(true)}><Plus size={16} aria-hidden="true" /> Create event</Button></header>
    <section className={styles.controls} aria-label="Find events">
      <div className={styles.tabs} role="group" aria-label="Event collection">{collections.map((item) => <button key={item.value} type="button" aria-pressed={view === item.value} onClick={() => { if (view !== item.value) { prepareRefresh(); setView(item.value); if (item.value === "past") { setDate("all"); setBounds({}); } } }}>{item.label}</button>)}</div>
      <div className={styles.toolbar}>
        <form role="search" aria-label="Event search" onSubmit={search} className={styles.search}><Search size={17} aria-hidden="true" /><input ref={searchInput} aria-label="Search events" placeholder="Search topic, event, or location" maxLength={200} value={query} onChange={(event) => setQuery(event.target.value)} />{query ? <button className={styles.clearSearch} type="button" aria-label="Clear event search" onClick={() => { setQuery(""); searchInput.current?.focus(); if (appliedQuery) { prepareRefresh(); setAppliedQuery(""); } }}><X size={15} aria-hidden="true" /></button> : null}<button type="submit" className={styles.searchButton}>Search</button></form>
        <label className={styles.filter}><Globe2 size={15} aria-hidden="true" /><select aria-label="Event format" value={mode} onChange={(event) => { prepareRefresh(); setMode(event.target.value); setRefresh((value) => value + 1); }}><option value="all">All formats</option><option value="ONLINE">Online</option><option value="OFFLINE">In person</option><option value="HYBRID">Hybrid</option></select></label>
        {view !== "past" ? <label className={styles.filter}><CalendarDays size={15} aria-hidden="true" /><select aria-label="Event date" value={date} onChange={(event) => { const next = event.target.value as DateFilter; prepareRefresh(); setDate(next); setBounds(eventDateBounds(next)); setRefresh((value) => value + 1); }}><option value="all">Any date</option><option value="this-week">This week</option><option value="this-month">This month</option></select></label> : null}
      </div>
    </section>
    <section aria-labelledby="event-results-title" aria-busy={!live && !error}>
      <header className={styles.resultHeader}><div><h2 id="event-results-title">{collection.title}</h2><p>{filtered ? [appliedQuery ? `“${appliedQuery}”` : "All topics", mode === "all" ? "All formats" : mode === "OFFLINE" ? "In person" : mode === "ONLINE" ? "Online" : "Hybrid", date === "all" ? "Any date" : date === "this-week" ? "This week" : "This month"].join(" · ") : collection.description}</p></div><div className={styles.resultActions}>{live ? <span aria-live="polite">{items.length}{nextCursor ? "+" : ""} {items.length === 1 && !nextCursor ? "event" : "events"} shown</span> : null}{filtered ? <button type="button" onClick={clearFilters}>Clear filters</button> : null}</div></header>
      {!live && !error ? <div className={styles.state}><LoadingState label="Loading events…" /></div> : error ? <div className={styles.state}><EmptyState title="Events are temporarily unavailable." description={error} action={<Button onClick={() => { prepareRefresh(); setRefresh((value) => value + 1); }}>Try again</Button>} /></div> : items.length ? <>
        <div className={styles.list} role="list" aria-label="Event results">{items.map((item) => <div role="listitem" key={item.id}><EventCard event={item} onRsvpChange={(status) => updateRsvp(item.id, status)} /></div>)}</div>
        {nextCursor ? <div className={styles.pagination}>{pageError ? <p role="alert">{pageError}</p> : null}<Button variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? <><LoaderCircle size={15} className="spin" aria-hidden="true" /> Loading…</> : "Load more events"}</Button></div> : null}
      </> : <div className={styles.state}><EmptyState title={filtered ? "No events match these filters." : view === "hosting" ? "Your next gathering starts here." : view === "attending" ? "Your calendar has room for something good." : view === "past" ? "Your event history will appear here." : "No upcoming events just yet."} description={filtered ? "Try a different topic, date, or format." : view === "hosting" ? "Bring people together for a focused conversation or workshop." : "Explore upcoming gatherings or create one around something you care about."} action={filtered ? <Button variant="secondary" onClick={clearFilters}>Show all events</Button> : view === "hosting" || view === "recommended" ? <Button onClick={() => setCreateOpen(true)}>Create your first event</Button> : <Button variant="secondary" onClick={() => { prepareRefresh(); setView("recommended"); }}>Explore events</Button>} /></div>}
    </section>
    <footer className={styles.footer}><span>Times shown in your local timezone.</span><Link href="/agent?prompt=Help%20me%20organize%20an%20event">Plan an event with Kinlume <ArrowRight size={14} aria-hidden="true" /></Link></footer>
    {createOpen ? <CreateEventDialog onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); setView("hosting"); clearFilters(); }} /> : null}
  </div>;
}
