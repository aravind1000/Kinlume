"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Plus, Search, Sparkles, X } from "lucide-react";
import { circleCreateSchema } from "@/lib/validation/community";
import { apiRequest, NexusApiError } from "./api-client";
import { CircleCard } from "./cards";
import { CircleInvitations } from "./circle-membership";
import { adaptCircles } from "./data-adapters";
import { ResourceDialog } from "./resource-dialog";
import type { CircleSummary } from "./types";
import { Button, EmptyState, LoadingState, Tag } from "./ui";
import styles from "./circles-explorer.module.css";

function CreateCircleDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [rules, setRules] = useState("");
  const [tags, setTags] = useState("");
  const [visibility, setVisibility] = useState("PUBLIC");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    const parsed = circleCreateSchema.safeParse({ name, description, category, rules, visibility, tags: tags.split(",").map((item) => item.trim()).filter(Boolean) });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${issue.path[0] === "tags" ? "Tags (up to 15, each 1–40 characters)" : String(issue.path[0])}: ${issue.message}` : "Check the Circle details and try again.");
      return;
    }
    pending.current = true;
    setSubmitting(true); setError("");
    try {
      await apiRequest("/api/circles", { method: "POST", body: JSON.stringify(parsed.data) });
      onCreated();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Could not create this Circle.");
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return <ResourceDialog title="Create a Circle" description="Bring people together around a shared interest or goal." onClose={onClose} busy={submitting}>
    <form className={`resource-form ${styles.createForm}`} onSubmit={submit}>
      <fieldset disabled={submitting}>
        <div className="field-pair"><label><span>Name</span><input value={name} onChange={(event) => setName(event.target.value)} minLength={3} maxLength={100} required /></label><label><span>Category</span><input value={category} onChange={(event) => setCategory(event.target.value)} minLength={2} maxLength={80} placeholder="Engineering" required /></label></div>
        <label><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} minLength={20} maxLength={3000} rows={3} placeholder="Who is this Circle for, and what will you share?" required /></label>
        <label><span>Rules</span><textarea value={rules} onChange={(event) => setRules(event.target.value)} minLength={10} maxLength={3000} rows={3} placeholder="Be helpful, respect others, and protect private context." required /></label>
        <div className="field-pair"><label><span>Tags</span><input aria-label="Tags" aria-describedby="circle-tags-help" value={tags} onChange={(event) => setTags(event.target.value)} maxLength={628} placeholder="AI, Product, Engineering" /><small id="circle-tags-help">Comma separated · up to 15 tags</small></label><label><span>Visibility</span><select value={visibility} onChange={(event) => setVisibility(event.target.value)}><option value="PUBLIC">Public</option><option value="PRIVATE">Private</option><option value="INVITE_ONLY">Invite only</option></select></label></div>
      </fieldset>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button><Button type="submit" disabled={submitting}>{submitting ? <><LoaderCircle className="spin" size={15} aria-hidden="true" /> Creating…</> : "Create Circle"}</Button></footer>
    </form>
  </ResourceDialog>;
}

export function CirclesExplorer() {
  const [items, setItems] = useState<CircleSummary[]>([]);
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [view, setView] = useState<"recommended" | "joined">("recommended");
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [summaryCircleId, setSummaryCircleId] = useState("");
  const [summary, setSummary] = useState<{ circleId: string; summary: string; themes: string[] } | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const summaryRequest = useRef<AbortController | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const joined = live ? items.filter((item) => item.joined) : [];
  const summaryTarget = joined.find((item) => item.id === summaryCircleId) ?? joined[0];

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "30", view });
    if (appliedQuery) params.set("q", appliedQuery);
    apiRequest<unknown>(`/api/circles?${params}`, { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      setItems(adaptCircles(payload)); setLive(true); setFailed(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setItems([]); setLive(false); setFailed(true);
    });
    return () => { controller.abort(); summaryRequest.current?.abort(); };
  }, [appliedQuery, refresh, view]);

  function resetSummary() {
    summaryRequest.current?.abort(); summaryRequest.current = null;
    setSummary(null); setSummaryError(""); setSummaryLoading(false);
  }
  function prepareRefresh() { resetSummary(); setLive(false); setFailed(false); }
  function changeView(next: typeof view) { if (view !== next) { prepareRefresh(); setView(next); } }
  function clearSearch() {
    setQuery("");
    if (appliedQuery) { prepareRefresh(); setAppliedQuery(""); }
    searchInput.current?.focus();
  }
  function search(event: FormEvent) {
    event.preventDefault(); prepareRefresh(); setAppliedQuery(query.trim()); setRefresh((value) => value + 1);
  }

  async function createSummary() {
    if (!summaryTarget || summaryRequest.current) return;
    const controller = new AbortController();
    summaryRequest.current = controller;
    const circleId = summaryTarget.id;
    setSummaryLoading(true); setSummaryError("");
    try {
      const payload = await apiRequest<unknown>(`/api/circles/${encodeURIComponent(circleId)}/summary`, { method: "POST", signal: controller.signal });
      if (controller.signal.aborted) return;
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      const value = root && typeof root.summary === "object" && root.summary !== null ? root.summary as Record<string, unknown> : null;
      if (!value || typeof value.summary !== "string" || !value.summary.trim()) throw new Error("Invalid summary");
      setSummary({ circleId, summary: value.summary, themes: Array.isArray(value.themes) ? value.themes.filter((item): item is string => typeof item === "string") : [] });
    } catch (requestError: unknown) {
      if (!controller.signal.aborted) setSummaryError(requestError instanceof NexusApiError ? requestError.message : "A discussion brief could not be generated. Please try again.");
    } finally {
      if (summaryRequest.current === controller) { summaryRequest.current = null; setSummaryLoading(false); }
    }
  }

  return <div className={`circles-page ${styles.explorer}`}>
    <header className={styles.heading}>
      <div><h1>Circles</h1><p>Find a community. Share what you know.</p></div>
      <Button onClick={() => setCreateOpen(true)}><Plus size={16} aria-hidden="true" /> Create Circle</Button>
    </header>
    <div className={styles.invitations}><CircleInvitations /></div>
    <section className={styles.controls} aria-label="Find Circles">
      <form className={styles.search} role="search" aria-label="Circle search" onSubmit={search}>
        <Search size={18} aria-hidden="true" />
        <input ref={searchInput} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Circles, topics, or expertise" aria-label="Search Circles" maxLength={200} />
        {query ? <button className={styles.clear} type="button" aria-label="Clear Circle search" onClick={clearSearch}><X size={16} aria-hidden="true" /></button> : null}
        <button className={styles.searchButton} type="submit">Search</button>
      </form>
      <div className={styles.tabs} role="group" aria-label="Circle collection">
        <button type="button" aria-pressed={view === "recommended"} onClick={() => changeView("recommended")}>For you</button>
        <button type="button" aria-pressed={view === "joined"} onClick={() => changeView("joined")}>Your Circles</button>
      </div>
    </section>
    <section className={styles.results} aria-labelledby="circle-results-heading" aria-busy={!live && !failed}>
      <header className={styles.resultHeader}><div><h2 id="circle-results-heading">{view === "joined" ? "Your communities" : "Explore Circles"}</h2>{appliedQuery ? <p>Results for “{appliedQuery}”</p> : null}</div>{live ? <span>{items.length === 30 ? "Showing 30 Circles" : `${items.length} ${items.length === 1 ? "Circle" : "Circles"}`}</span> : null}</header>
      {!live && !failed ? <div className={styles.state}><LoadingState label="Loading live Circles…" /></div> : failed ? <div className={styles.state}><EmptyState title="Circles are temporarily unavailable." description="We couldn’t load your communities. Please try again." action={<Button onClick={() => { prepareRefresh(); setRefresh((value) => value + 1); }}>Try again</Button>} /></div> : items.length ? <div className={`circle-grid ${styles.grid}`}>{items.map((item) => <CircleCard key={item.id} circle={item} presentation="compact" onMembershipChange={(status) => setItems((current) => current.map((circle) => circle.id === item.id ? { ...circle, membershipStatus: status, joined: status === "ACTIVE", members: circle.members + (status === "ACTIVE" && !circle.joined ? 1 : 0) } : circle))} />)}</div> : <div className={styles.state}><EmptyState title={appliedQuery ? "No Circles match your search." : view === "joined" ? "You haven’t joined a Circle yet." : "Make room for a new community."} description={appliedQuery ? "Try a broader topic or clear your search to see more communities." : view === "joined" ? "Find people who share your interests, then join the conversation." : "Create a Circle around a shared interest, project, or goal."} action={appliedQuery ? <Button variant="secondary" onClick={clearSearch}>Clear search</Button> : view === "joined" ? <Button variant="secondary" onClick={() => changeView("recommended")}>Explore Circles</Button> : <Button onClick={() => setCreateOpen(true)}>Create Circle</Button>} /></div>}
    </section>
    {live && items.length ? <details className={styles.brief}>
      <summary><Sparkles size={17} aria-hidden="true" /><span>Discussion brief<small>Catch up on a Circle you’ve joined</small></span><ChevronDown size={16} aria-hidden="true" /></summary>
      <div className={styles.briefContent}>
        {summaryTarget ? <><div className={styles.briefControls}><label><span>Circle to summarize</span><select aria-label="Circle to summarize" value={summaryTarget.id} onChange={(event) => { resetSummary(); setSummaryCircleId(event.target.value); }}>{joined.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><Button variant="secondary" onClick={() => void createSummary()} disabled={summaryLoading}>{summaryLoading ? <><LoaderCircle className="spin" size={14} aria-hidden="true" /> Summarizing…</> : summary?.circleId === summaryTarget.id ? "Refresh brief" : "Generate brief"}</Button></div><p>Based on discussions you can access in {summaryTarget.name}.</p></> : <p>Join a Circle to generate a brief, or open Your Circles to choose a community.</p>}
        {summaryTarget && summary?.circleId === summaryTarget.id ? <div className={styles.summaryResult} role="status"><p>{summary.summary}</p>{summary.themes.length ? <div>{[...new Set(summary.themes)].map((theme) => <Tag key={theme}>{theme}</Tag>)}</div> : null}</div> : null}
        {summaryError ? <p className="inline-error" role="alert">{summaryError}</p> : null}
      </div>
    </details> : null}
    {createOpen ? <CreateCircleDialog onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); prepareRefresh(); setQuery(""); setAppliedQuery(""); setView("joined"); setRefresh((value) => value + 1); }} /> : null}
  </div>;
}
