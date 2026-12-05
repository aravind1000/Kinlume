"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { BookOpen, ListFilter, LoaderCircle, Plus, Search, X } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { JourneyCard } from "./journey-card";
import { JourneyDialog, JourneyProgressDialog } from "./journey-dialogs";
import { journeyTypes, parseJourneyPage, type JourneySummary } from "./journey-data";
import { Button, EmptyState, LoadingState } from "./ui";
import styles from "./journeys-experience.module.css";

export { adaptJourneys, type JourneySummary } from "./journey-data";
const collections = [
  { value: "explore", label: "Explore", title: "See what people are working toward", description: "Projects, learning, and meaningful progress from across your network." },
  { value: "mine", label: "Your journeys", title: "Your work, in progress", description: "Document decisions, share milestones, and keep moving forward." },
  { value: "following", label: "Following", title: "Progress you’re following", description: "Keep up with the work that interests you, without following every post." },
] as const;

export function JourneysExperience() {
  const [view, setView] = useState<(typeof collections)[number]["value"]>("explore");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [type, setType] = useState("all");
  const [status, setStatus] = useState("all");
  const [items, setItems] = useState<JourneySummary[]>([]);
  const [live, setLive] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [progressJourney, setProgressJourney] = useState<JourneySummary | null>(null);
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  const pageRequest = useRef<AbortController | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const params = new URLSearchParams({ limit: "12", view, status });
  if (appliedQuery) params.set("q", appliedQuery);
  if (type !== "all") params.set("type", type);
  const endpoint = `/api/journeys?${params}`;
  const collection = collections.find((item) => item.value === view)!;
  const filtered = Boolean(appliedQuery || type !== "all" || status !== "all");

  useEffect(() => {
    const controller = new AbortController();
    const version = ++revision.current;
    apiRequest<unknown>(endpoint, { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted || version !== revision.current) return;
      const page = parseJourneyPage(payload);
      setItems(page.items); setNextCursor(page.nextCursor); setLive(true); setError("");
    }).catch((cause: unknown) => {
      if (controller.signal.aborted || version !== revision.current) return;
      setItems([]); setNextCursor(null); setLive(false); setError(cause instanceof Error ? cause.message : "We couldn’t load your journeys.");
    });
    return () => { controller.abort(); pageRequest.current?.abort(); pageRequest.current = null; };
  }, [endpoint, refresh]);

  function prepareRefresh() {
    ++revision.current; pageRequest.current?.abort(); pageRequest.current = null;
    setLive(false); setError(""); setPageError(""); setLoadingMore(false); setNextCursor(null); setNotice("");
  }
  function clearFilters() {
    prepareRefresh(); setQuery(""); setAppliedQuery(""); setType("all"); setStatus("all"); setRefresh((value) => value + 1);
  }
  function search(event: FormEvent) { event.preventDefault(); prepareRefresh(); setAppliedQuery(query.trim()); setRefresh((value) => value + 1); }
  async function loadMore() {
    if (!nextCursor || !live || pageRequest.current) return;
    const controller = new AbortController(); pageRequest.current = controller;
    const version = revision.current; const cursor = nextCursor;
    setLoadingMore(true); setPageError("");
    try {
      const raw = await apiRequest<unknown>(`${endpoint}&cursor=${encodeURIComponent(cursor)}`, { signal: controller.signal });
      if (controller.signal.aborted || version !== revision.current) return;
      const page = parseJourneyPage(raw);
      setItems((current) => { const ids = new Set(current.map((item) => item.id)); return [...current, ...page.items.filter((item) => !ids.has(item.id))]; });
      setNextCursor(page.nextCursor === cursor ? null : page.nextCursor);
    } catch (cause) {
      if (!controller.signal.aborted && version === revision.current) setPageError(cause instanceof Error ? cause.message : "Could not load more journeys. Try again.");
    } finally {
      if (pageRequest.current === controller) pageRequest.current = null;
      if (!controller.signal.aborted && version === revision.current) setLoadingMore(false);
    }
  }
  function updateFollowing(id: string, following: boolean) {
    setItems((rows) => rows.flatMap((row) => row.id !== id ? [row] : view === "following" && !following ? [] : [{ ...row, following, followers: Math.max(0, row.followers + Number(following) - Number(row.following)) }]));
    setNotice(following ? "Journey added to Following." : "You’re no longer following this journey.");
  }
  function refreshUnavailable() { setProgressJourney(null); prepareRefresh(); setRefresh((value) => value + 1); }
  function handleDenied(cause: unknown) {
    if (!(cause instanceof NexusApiError) || ![401, 403, 404].includes(cause.status)) return false;
    refreshUnavailable(); return true;
  }

  return <div className={`journeys-page ${styles.explorer}`}>
    <header className={styles.heading}><div><h1>Journeys</h1><p>Follow the work. See the progress. Find your people.</p></div><Button onClick={() => setCreateOpen(true)}><Plus size={16} aria-hidden="true" /> Start a journey</Button></header>
    <section className={styles.controls} aria-label="Find journeys">
      <div className={styles.tabs} role="group" aria-label="Journey collection">{collections.map((item) => <button type="button" key={item.value} aria-pressed={view === item.value} onClick={() => { if (view !== item.value) { prepareRefresh(); setView(item.value); } }}>{item.label}</button>)}</div>
      <div className={styles.toolbar}>
        <form role="search" aria-label="Journey search" onSubmit={search} className={styles.search}><Search size={17} aria-hidden="true" /><input ref={searchInput} aria-label="Search journeys" placeholder="Search journeys or topics" maxLength={200} value={query} onChange={(event) => setQuery(event.target.value)} />{query ? <button type="button" className={styles.clearSearch} aria-label="Clear journey search" onClick={() => { setQuery(""); searchInput.current?.focus(); if (appliedQuery) { prepareRefresh(); setAppliedQuery(""); } }}><X size={15} aria-hidden="true" /></button> : null}<button type="submit" className={styles.searchButton}>Search</button></form>
        <label className={styles.filter}><BookOpen size={15} aria-hidden="true" /><select aria-label="Journey type" value={type} onChange={(event) => { prepareRefresh(); setType(event.target.value); setRefresh((value) => value + 1); }}><option value="all">All types</option>{journeyTypes.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
        <label className={styles.filter}><ListFilter size={15} aria-hidden="true" /><select aria-label="Status" value={status} onChange={(event) => { prepareRefresh(); setStatus(event.target.value); setRefresh((value) => value + 1); }}><option value="all">All statuses</option><option value="active">In progress</option><option value="completed">Completed</option></select></label>
      </div>
    </section>
    {notice ? <p role="status" className={styles.notice}>{notice}</p> : null}
    <section aria-labelledby="journey-results-title" aria-busy={!live && !error}>
      <header className={styles.resultHeader}><div><h2 id="journey-results-title">{collection.title}</h2><p>{filtered ? [appliedQuery ? `“${appliedQuery}”` : "All topics", type === "all" ? "All types" : journeyTypes.find(([value]) => value === type)?.[1], status === "all" ? "All statuses" : status === "active" ? "In progress" : "Completed"].join(" · ") : collection.description}</p></div><div className={styles.resultActions}>{live ? <span aria-live="polite">{items.length}{nextCursor ? "+" : ""} {items.length === 1 && !nextCursor ? "journey" : "journeys"} shown</span> : null}{filtered ? <button type="button" onClick={clearFilters}>Clear filters</button> : null}</div></header>
      {!live && !error ? <div className={styles.state}><LoadingState label="Loading journeys…" /></div> : error ? <div className={styles.state}><EmptyState title="Journeys are temporarily unavailable." description={error} action={<Button onClick={() => { prepareRefresh(); setRefresh((value) => value + 1); }}>Try again</Button>} /></div> : items.length ? <>
        <div className={styles.list} role="list" aria-label="Journey results">{items.map((journey) => <div role="listitem" key={journey.id}><JourneyCard journey={journey} onPost={() => setProgressJourney(journey)} onFollowChange={(following) => updateFollowing(journey.id, following)} onUnavailable={refreshUnavailable} /></div>)}</div>
        {nextCursor ? <div className={styles.pagination}>{pageError ? <p role="alert">{pageError}</p> : null}<Button variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? <><LoaderCircle size={15} className="spin" aria-hidden="true" /> Loading…</> : "Load more journeys"}</Button></div> : null}
      </> : <div className={styles.state}><EmptyState icon={<BookOpen size={24} />} title={filtered ? "No journeys match these filters." : view === "mine" ? "Every journey starts somewhere." : view === "following" ? "Follow the work that interests you." : "Your network’s next chapter starts here."} description={filtered ? "Try a different topic, type, or status." : view === "mine" ? "Start a project, learning goal, or career transition and share what changes." : view === "following" ? "Explore journeys and follow a project to keep its updates here." : "Start a journey to give future collaborators context about what you’re doing."} action={filtered ? <Button variant="secondary" onClick={clearFilters}>Show all journeys</Button> : view === "following" ? <Button variant="secondary" onClick={() => { prepareRefresh(); setView("explore"); }}>Explore journeys</Button> : <Button onClick={() => setCreateOpen(true)}>Start your first journey</Button>} /></div>}
    </section>
    <footer className={styles.footer}>Follow a journey, not someone’s entire feed. You choose who sees yours.</footer>
    {createOpen ? <JourneyDialog onClose={() => setCreateOpen(false)} onSaved={() => { setCreateOpen(false); setView("mine"); clearFilters(); setNotice("Journey created. Share your first update when you’re ready."); }} /> : null}
    {progressJourney ? <JourneyProgressDialog journey={progressJourney} onAccessDenied={handleDenied} onClose={() => setProgressJourney(null)} onSaved={() => { setProgressJourney(null); prepareRefresh(); setRefresh((value) => value + 1); setNotice("Your progress update was posted."); }} /> : null}
  </div>;
}
