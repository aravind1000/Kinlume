"use client";

import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bookmark,
  BrainCircuit,
  BriefcaseBusiness,
  ChevronDown,
  Compass,
  Globe2,
  LoaderCircle,
  Plus,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  X
} from "lucide-react";
import { apiRequest } from "./api-client";
import { ResourceDialog as DialogShell } from "./resource-dialog";
import { adaptOpportunities } from "./data-adapters";
import type { OpportunitySummary } from "./types";
import { OpportunityListItem } from "./opportunity-list-item";
import { OpportunityDetail } from "./opportunity-detail";
import { Button, EmptyState, LoadingState } from "./ui";
import { PlanLimitNotice, recoveryFromError, type ErrorRecovery } from "./plan-limit-notice";
import opportunityStyles from "./opportunities-explorer.module.css";

const opportunityTypes = ["All", "Jobs", "Freelance", "Mentorship", "Cofounder", "Projects", "Events", "Competitions", "Collaboration", "Learning"];
const typeValue: Record<string, string> = { Jobs: "JOB", Freelance: "FREELANCE", Mentorship: "MENTORSHIP", Cofounder: "COFOUNDER", Projects: "PROJECT", Events: "EVENT", Competitions: "COMPETITION", Collaboration: "COLLABORATION", Learning: "LEARNING" };

function subscribeOpportunityLayout(onChange: () => void) {
  const media = window.matchMedia?.("(min-width: 960px)");
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}
const desktopOpportunityLayout = () => window.matchMedia?.("(min-width: 960px)").matches ?? false;
const serverOpportunityLayout = () => false;

function viewerIdFrom(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const root = payload as Record<string, unknown>;
  const user = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : root;
  return typeof user.id === "string" ? user.id : undefined;
}

function CreateOpportunityDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState(""); const [description, setDescription] = useState(""); const [type, setType] = useState("COLLABORATION");
  const [skills, setSkills] = useState(""); const [location, setLocation] = useState(""); const [remote, setRemote] = useState(true); const [deadline, setDeadline] = useState("");
  const [submitting, setSubmitting] = useState(false); const [error, setError] = useState<ErrorRecovery | null>(null);
  async function submit(event: FormEvent) { event.preventDefault(); if (submitting) return; setSubmitting(true); setError(null); try { await apiRequest<unknown>("/api/opportunities", { method: "POST", body: JSON.stringify({ type, title, description, skills: skills.split(",").map((item) => item.trim()).filter(Boolean), deadline: deadline ? new Date(deadline).toISOString() : undefined, location: location || undefined, remote, visibility: "PUBLIC" }) }); onCreated(); } catch (requestError: unknown) { setError(recoveryFromError(requestError, "Could not create this opportunity.", true)); setSubmitting(false); } }
  return <DialogShell title="Create an opportunity" description="Make the objective and the person you need easy to understand." onClose={onClose} busy={submitting}>
    <form className={`resource-form ${opportunityStyles.createForm}`} onSubmit={submit}>
      <div className="field-pair"><label><span>Opportunity type</span><select value={type} onChange={(event) => setType(event.target.value)}>{Object.entries(typeValue).map(([label, value]) => <option value={value} key={value}>{label}</option>)}</select></label><label><span>Location</span><input value={location} onChange={(event) => setLocation(event.target.value)} maxLength={160} placeholder="Bengaluru or remote" /></label></div>
      <label><span>Title</span><input value={title} onChange={(event) => setTitle(event.target.value)} minLength={4} maxLength={140} placeholder="Founding designer for an AI education product" required /></label>
      <label><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} minLength={20} maxLength={8000} rows={5} placeholder="What is the objective, why does it matter, and what would this person own?" required /></label>
      <label><span>Skills · comma separated</span><input value={skills} onChange={(event) => setSkills(event.target.value)} placeholder="Product design, user research, design systems" /></label>
      <div className="field-pair"><label><span>Deadline</span><input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} /></label><label className={opportunityStyles.remoteCheckbox}><input type="checkbox" checked={remote} onChange={(event) => setRemote(event.target.checked)} /><span>Remote is welcome</span></label></div>
      {error ? <PlanLimitNotice recovery={error} /> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button><Button type="submit" disabled={submitting}>{submitting ? <><LoaderCircle className="spin" size={15} /> Publishing…</> : <>Publish opportunity <ArrowRight size={15} /></>}</Button></footer>
    </form>
  </DialogShell>;
}

export function OpportunitiesExplorer({ initialQuery = "" }: { initialQuery?: string }) {
  const collections = [
    { value: "all", label: "Explore", icon: Compass, title: "Explore opportunities", description: "Ranked using your skills, goals, and work preferences." },
    { value: "mine", label: "Your listings", icon: BriefcaseBusiness, title: "Your listings", description: "Manage your openings and the people who want to contribute." },
    { value: "applied", label: "Your applications", icon: Send, title: "Your applications", description: "Follow the opportunities you have reached out about." },
    { value: "saved", label: "Saved", icon: Bookmark, title: "Saved opportunities", description: "A shortlist of possibilities you want to come back to." },
  ] as const;
  const [view, setView] = useState<(typeof collections)[number]["value"]>("all");
  const [items, setItems] = useState<OpportunitySummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const desktop = useSyncExternalStore(subscribeOpportunityLayout, desktopOpportunityLayout, serverOpportunityLayout);
  const selected = items.find((item) => item.id === selectedId) ?? items[0];
  const [viewerId, setViewerId] = useState<string>();
  const [activeType, setActiveType] = useState("All");
  const [query, setQuery] = useState(initialQuery);
  const [appliedQuery, setAppliedQuery] = useState(initialQuery.trim());
  const [locationMode, setLocationMode] = useState<"all" | "remote">("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [paginationError, setPaginationError] = useState("");
  const [applicationNotice, setApplicationNotice] = useState(false);
  const requestRevision = useRef(0);
  const paginationRequest = useRef<AbortController | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const collection = collections.find((item) => item.value === view)!;
  const filtered = Boolean(appliedQuery || activeType !== "All" || locationMode !== "all");
  const params = new URLSearchParams({ limit: "24", view });
  if (activeType !== "All") params.set("type", typeValue[activeType] ?? activeType.toUpperCase());
  if (appliedQuery) params.set("q", appliedQuery);
  if (locationMode === "remote") params.set("remote", "true");
  const endpoint = `/api/opportunities?${params}`;

  useEffect(() => {
    const controller = new AbortController();
    const revision = ++requestRevision.current;
    Promise.all([
      apiRequest<unknown>(endpoint, { signal: controller.signal }),
      apiRequest<unknown>("/api/me", { signal: controller.signal }).catch(() => null),
    ]).then(([payload, viewerPayload]) => {
      if (controller.signal.aborted || revision !== requestRevision.current) return;
      const id = viewerIdFrom(viewerPayload);
      setViewerId(id);
      const adapted = adaptOpportunities(payload, id);
      setItems(view === "all" ? adapted.filter((item) => !item.applied) : adapted);
      setNextCursor(opportunityCursor(payload));
      setLive(true);
      setFailed(false);
    }).catch(() => {
      if (controller.signal.aborted || revision !== requestRevision.current) return;
      setItems([]); setNextCursor(null); setLive(false); setFailed(true);
    });
    return () => { controller.abort(); paginationRequest.current?.abort(); };
  }, [endpoint, refresh, view]);

  function prepareRefresh() {
    paginationRequest.current?.abort();
    paginationRequest.current = null;
    setLive(false); setFailed(false); setLoadingMore(false); setPaginationError(""); setNextCursor(null); setSelectedId(null);
  }

  function clearFilters() {
    prepareRefresh(); setQuery(""); setAppliedQuery(""); setActiveType("All"); setLocationMode("all");
    setRefresh((value) => value + 1);
  }

  function search(event: FormEvent) {
    event.preventDefault(); prepareRefresh(); setAppliedQuery(query.trim()); setRefresh((value) => value + 1);
  }

  function applicationConfirmed(id: string) {
    // Invalidate an older page response before it can put an applied row back.
    requestRevision.current += 1;
    paginationRequest.current?.abort(); paginationRequest.current = null;
    setLoadingMore(false); setPaginationError(""); setNextCursor(null);
    setItems((current) => view === "all" ? current.filter((item) => item.id !== id) : current.map((item) => item.id === id ? { ...item, applied: true } : item));
    setApplicationNotice(true);
    setRefresh((value) => value + 1);
  }

  function viewApplications() {
    setApplicationNotice(false); setView("applied"); clearFilters();
  }

  async function loadMore() {
    if (!nextCursor || !live || loadingMore || paginationRequest.current) return;
    const controller = new AbortController();
    paginationRequest.current = controller;
    const revision = requestRevision.current;
    const cursor = nextCursor;
    setLoadingMore(true); setPaginationError("");
    try {
      const payload = await apiRequest<unknown>(`${endpoint}&cursor=${encodeURIComponent(cursor)}`, { signal: controller.signal });
      if (controller.signal.aborted || revision !== requestRevision.current) return;
      const adapted = adaptOpportunities(payload, viewerId);
      const incoming = view === "all" ? adapted.filter((item) => !item.applied) : adapted;
      setItems((current) => {
        const ids = new Set(current.map((item) => item.id));
        return [...current, ...incoming.filter((item) => { if (ids.has(item.id)) return false; ids.add(item.id); return true; })];
      });
      const next = opportunityCursor(payload);
      setNextCursor(next === cursor ? null : next);
    } catch {
      if (!controller.signal.aborted && revision === requestRevision.current) setPaginationError("More opportunities could not be loaded. Your current results are still here. Try again.");
    } finally {
      if (paginationRequest.current === controller) paginationRequest.current = null;
      if (!controller.signal.aborted && revision === requestRevision.current) setLoadingMore(false);
    }
  }

  const empty = view === "saved"
    ? { title: "No saved opportunities yet.", description: "Save an opportunity that catches your eye. Your shortlist will be waiting here." }
    : view === "applied"
      ? { title: "Your next step starts with an application.", description: "Explore a listing, see what you can contribute, and start a conversation." }
      : view === "mine"
        ? { title: "Put your next idea in good company.", description: "Create your first listing and tell people what you want to build together." }
        : { title: "No new opportunities right now.", description: "Listings you have already applied to stay in Your applications. Try another search or check back for new opportunities." };

  return <div className={`opportunities-page ${opportunityStyles.explorer}`}>
    <header className={opportunityStyles.heading}>
      <div><h1>Opportunities</h1><p>Find your next role, project, or collaboration.</p></div>
      <Button aria-label="Create opportunity" onClick={() => setCreateOpen(true)}><Plus size={17} aria-hidden="true" /><span>Create<span className={opportunityStyles.createSuffix}> opportunity</span></span></Button>
    </header>

    <div className={opportunityStyles.collections} role="group" aria-label="Opportunity collection">
      {collections.map(({ value, label, icon: Icon }) => <button type="button" key={value} aria-pressed={view === value} onClick={() => { if (view !== value) { prepareRefresh(); setView(value); } }}><Icon size={17} aria-hidden="true" /><span>{label}</span></button>)}
    </div>
    {applicationNotice ? <div className={opportunityStyles.applicationNotice} role="status"><span>Application sent. You can track this opportunity in Your applications.</span><button type="button" onClick={viewApplications}>View your applications <ArrowRight size={14} aria-hidden="true" /></button><button type="button" aria-label="Dismiss application confirmation" onClick={() => setApplicationNotice(false)}><X size={15} aria-hidden="true" /></button></div> : null}

    <section className={opportunityStyles.filters} aria-label="Find opportunities">
      <div className={opportunityStyles.searchRow}>
        <form onSubmit={search} role="search" aria-label="Opportunity search"><Search size={19} aria-hidden="true" /><input ref={searchInput} aria-label="Search opportunities" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by role, skill, or goal" maxLength={200} autoComplete="off" enterKeyHint="search" />{query ? <button className={opportunityStyles.clearSearch} type="button" aria-label="Clear opportunity search" onClick={() => { setQuery(""); searchInput.current?.focus(); if (appliedQuery) { prepareRefresh(); setAppliedQuery(""); } }}><X size={16} aria-hidden="true" /></button> : null}<button className={opportunityStyles.searchButton} type="submit">Search</button></form>
        <label className={opportunityStyles.location}><Globe2 size={17} aria-hidden="true" /><select aria-label="Location mode" value={locationMode} onChange={(event) => { const next = event.target.value === "remote" ? "remote" : "all"; if (next !== locationMode) { prepareRefresh(); setLocationMode(next); } }}><option value="all">Anywhere</option><option value="remote">Remote</option></select><ChevronDown size={14} aria-hidden="true" /></label>
        <label className={`${opportunityStyles.location} ${opportunityStyles.mobileType}`}><SlidersHorizontal size={16} aria-hidden="true" /><select aria-label="Opportunity type" value={activeType} onChange={(event) => { if (activeType !== event.target.value) { prepareRefresh(); setActiveType(event.target.value); } }}>{opportunityTypes.map((type) => <option key={type} value={type}>{type === "All" ? "All types" : type}</option>)}</select><ChevronDown size={14} aria-hidden="true" /></label>
      </div>
      <div className={opportunityStyles.types} role="group" aria-label="Opportunity type">{opportunityTypes.map((type) => <button type="button" key={type} aria-pressed={activeType === type} onClick={() => { if (activeType !== type) { prepareRefresh(); setActiveType(type); } }}>{type}</button>)}</div>
    </section>

    <section className={opportunityStyles.results} aria-labelledby="opportunity-results-heading" aria-busy={!live && !failed}>
      <header className={opportunityStyles.resultHeader}>
        <div><h2 id="opportunity-results-heading">{collection.title}{live ? <span className={opportunityStyles.resultCount} aria-label={`${items.length} opportunities shown`}>{items.length}{nextCursor ? "+" : ""}</span> : null}</h2><p>{filtered ? [appliedQuery ? `Results for “${appliedQuery}”` : "All searches", activeType === "All" ? "All types" : activeType, locationMode === "remote" ? "Remote" : "Anywhere"].join(" · ") : collection.description}</p></div>
        {filtered ? <button type="button" className={opportunityStyles.reset} onClick={clearFilters}><X size={14} aria-hidden="true" /> Clear filters</button> : null}
      </header>
      {!live && !failed ? <div className={opportunityStyles.state}><LoadingState label="Loading live opportunities…" /></div> : failed ? <div className={opportunityStyles.state}><EmptyState title="Opportunities are temporarily unavailable." description="We couldn’t load your opportunities. Please try again." action={<Button onClick={() => { prepareRefresh(); setRefresh((value) => value + 1); }}>Try again</Button>} /></div> : items.length ? <div className={opportunityStyles.workspace}>
        <div className={opportunityStyles.listColumn}>
          {desktop ? <a className={opportunityStyles.jumpToDetail} href="#opportunity-detail-panel">Jump to selected opportunity <ArrowRight size={14} aria-hidden="true" /></a> : null}
          <div className={opportunityStyles.listScroll}>
            <div role="list" aria-label="Opportunity results">{items.map((item) => <div role="listitem" key={item.id}><OpportunityListItem opportunity={item} selected={desktop && selected?.id === item.id} onSelect={setSelectedId} onSavedChange={(id, saved) => setItems((current) => view === "saved" && !saved ? current.filter((row) => row.id !== id) : current.map((row) => row.id === id ? { ...row, saved } : row))} /></div>)}</div>
            {nextCursor ? <div className={opportunityStyles.pagination}>{paginationError ? <p role="alert">{paginationError}</p> : null}<Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? <><LoaderCircle className="spin" size={16} aria-hidden="true" /> Loading more…</> : <>Load more opportunities <ArrowRight size={16} aria-hidden="true" /></>}</Button></div> : null}
          </div>
        </div>
        {desktop && selected ? <section key={selected.id} id="opportunity-detail-panel" className={opportunityStyles.detailPanel} aria-label="Opportunity details" tabIndex={-1}>
          <div className={opportunityStyles.detailToolbar}><span>Opportunity details</span><Link href={`/opportunities/${encodeURIComponent(selected.id)}`}>Open full listing <ArrowRight size={14} aria-hidden="true" /></Link></div>
          <OpportunityDetail opportunityId={selected.id} embedded onApplied={applicationConfirmed} onUpdated={() => setRefresh((value) => value + 1)} />
        </section> : null}
      </div> : <div className={opportunityStyles.state}><EmptyState title={filtered ? "No opportunities match these filters." : empty.title} description={filtered ? "Try a different skill, broaden your location, or clear your filters to see more possibilities." : empty.description} action={filtered ? <Button variant="secondary" onClick={clearFilters}>Show all opportunities</Button> : view === "mine" ? <Button onClick={() => setCreateOpen(true)}><Plus size={16} /> Create your first listing</Button> : view !== "all" ? <Button variant="secondary" onClick={() => { prepareRefresh(); setView("all"); }}>Explore opportunities</Button> : <Link href="/agent" className="button button-secondary"><BrainCircuit size={16} /> Ask Kinlume</Link>} /></div>}
    </section>

    <div className={opportunityStyles.agentHelp}><span className={opportunityStyles.agentIcon}><Sparkles size={19} aria-hidden="true" /></span><div><strong>Looking for something more specific?</strong><p>Tell Kinlume what you want to work on next.</p></div><Link href="/agent">Ask Kinlume <ArrowRight size={16} aria-hidden="true" /></Link></div>
    {createOpen ? <CreateOpportunityDialog onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); setView("mine"); clearFilters(); }} /> : null}
  </div>;
}

function opportunityCursor(payload: unknown): string | null {
  return typeof payload === "object" && payload !== null && "nextCursor" in payload && typeof payload.nextCursor === "string" && payload.nextCursor ? payload.nextCursor : null;
}

export { CirclesExplorer } from "./circles-explorer";

export { EventsExplorer } from "./events-explorer";
