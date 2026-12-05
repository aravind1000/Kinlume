"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Search, ShieldCheck, X } from "lucide-react";
import { apiRequest } from "./api-client";
import { PlanLimitNotice, recoveryFromError, type ErrorRecovery } from "./plan-limit-notice";
import { SearchResult } from "./search-result";
import { LoadingState } from "./ui";
import styles from "./search-experience.module.css";

const groups = ["people", "opportunities", "circles", "events", "projects"] as const;
type SearchGroup = typeof groups[number];
type SearchType = "all" | SearchGroup;
type Criteria = { query: string; type: SearchType; page: number };
type Results = Record<SearchGroup, Record<string, unknown>[]>;
type SearchResponse = { results: Results; hasMore: boolean };
const labels: Record<SearchType, string> = { all: "All", people: "People", opportunities: "Opportunities", circles: "Circles", events: "Events", projects: "Projects" };
const emptyResults: Results = { people: [], opportunities: [], circles: [], events: [], projects: [] };

function parseResponse(payload: unknown): SearchResponse {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid search response");
  const data = payload as Record<string, unknown>;
  if (!groups.some((group) => Array.isArray(data[group]))) throw new Error("Missing search results");
  const results = { ...emptyResults };
  for (const group of groups) {
    const items = data[group];
    if (items === undefined) continue;
    if (!Array.isArray(items)) throw new Error("Invalid search group");
    results[group] = items.map((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid search result");
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || !row.id.trim()) throw new Error("Missing search identity");
      if (typeof row.name !== "string" && typeof row.title !== "string") throw new Error("Missing search label");
      return row;
    });
  }
  const pagination = data.pagination;
  if (pagination !== undefined && (!pagination || typeof pagination !== "object" || Array.isArray(pagination) || typeof (pagination as Record<string, unknown>).hasMore !== "boolean")) throw new Error("Invalid search pagination");
  return { results, hasMore: pagination !== undefined && (pagination as Record<string, unknown>).hasMore === true };
}

function destination({ query, type, page }: Criteria): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (type !== "all") params.set("type", type);
  if (type !== "all" && page > 1) params.set("page", String(page));
  return `/search${params.size ? `?${params}` : ""}`;
}

/** URL state owns committed searches, including browser back and forward. */
export function SearchExperience() {
  const params = useSearchParams();
  const rawType = params.get("type");
  const type: SearchType = groups.some((group) => group === rawType) ? rawType as SearchGroup : "all";
  const rawPage = Number(params.get("page") ?? "1");
  const criteria: Criteria = { query: (params.get("q") ?? "").trim(), type, page: type !== "all" && Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage <= 100 ? rawPage : 1 };
  return <SearchWorkspace criteria={criteria} />;
}

function SearchWorkspace({ criteria }: { criteria: Criteria }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(criteria.query);
  const validSearch = criteria.query.length >= 2 && criteria.query.length <= 160;
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; results: Results; hasMore: boolean; error: ErrorRecovery | null }>({ status: validSearch ? "loading" : "ready", results: emptyResults, hasMore: false, error: null });
  const [refresh, setRefresh] = useState(0);
  const [navigating, startNavigation] = useTransition();
  const { query: committedQuery, type, page } = criteria;
  const criteriaKey = JSON.stringify(criteria);
  const [previousCriteria, setPreviousCriteria] = useState(criteriaKey);
  if (previousCriteria !== criteriaKey) {
    // Preserve the actual input and category buttons so URL navigation does not lose keyboard focus.
    setPreviousCriteria(criteriaKey);
    setQuery(criteria.query);
    setRefresh(0);
    setState({ status: validSearch ? "loading" : "ready", results: emptyResults, hasMore: false, error: null });
  }

  useEffect(() => {
    if (!validSearch) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: committedQuery, type, page: String(page), limit: type === "all" ? "8" : "12" });
    apiRequest<unknown>(`/api/search?${params}`, { signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) setState({ ...parseResponse(payload), status: "ready", error: null }); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ results: emptyResults, hasMore: false, status: "error", error: recoveryFromError(error, "Search could not reach the live Kinlume graph.") });
      });
    return () => controller.abort();
  }, [committedQuery, page, refresh, type, validSearch]);

  function retry() {
    setState({ results: emptyResults, hasMore: false, status: "loading", error: null });
    setRefresh((value) => value + 1);
  }
  function navigate(next: Criteria) {
    if (destination(next) === destination(criteria)) { if (validSearch) retry(); return; }
    startNavigation(() => router.push(destination(next), { scroll: false }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const value = query.trim();
    if (value.length < 2 || value.length > 160 || navigating || (state.status === "loading" && value === committedQuery)) return;
    navigate({ query: value, type, page: 1 });
  }
  function clear() {
    setQuery("");
    input.current?.focus();
    if (committedQuery) navigate({ query: "", type, page: 1 });
  }

  const busy = state.status === "loading" || navigating;
  const shownGroups: readonly SearchGroup[] = type === "all" ? groups : [type];
  const count = shownGroups.reduce((total, group) => total + state.results[group].length, 0);
  return <div className={styles.root}>
    <header className={styles.heading}>
      <div><h1>Search</h1><p>Find people, ideas, and opportunities worth exploring.</p></div>
      <Link href="/discover" className={styles.discoveryLink}>Discover people <ArrowRight size={14} aria-hidden="true" /></Link>
    </header>

    <section className={styles.workspace} aria-label="Search the network">
      <form className={styles.form} role="search" aria-label="Network search" onSubmit={submit}>
        <div className={styles.inputWrap}>
          <Search size={17} aria-hidden="true" />
          <input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={160} placeholder="Name, skill, goal, or keyword" aria-label="Global search" aria-describedby="network-search-hint" autoComplete="off" enterKeyHint="search" />
          {query ? <button type="button" className={styles.clear} onClick={clear} aria-label="Clear search"><X size={16} aria-hidden="true" /></button> : null}
        </div>
        <button type="submit" className={styles.primary} disabled={query.trim().length < 2 || query.trim().length > 160 || navigating || (state.status === "loading" && query.trim() === committedQuery)}>Search</button>
      </form>
      <p id="network-search-hint" className={styles.hint}>Use 2–160 characters. Search runs when you submit, not while you type.</p>
      <nav className={styles.filters} aria-label="Search categories">
        {(["all", ...groups] as const).map((group) => <button type="button" key={group} aria-current={type === group ? "page" : undefined} onClick={() => { if (type !== group) navigate({ query: committedQuery, type: group, page: 1 }); }} disabled={navigating}>{labels[group]}</button>)}
      </nav>
    </section>

    <div className={styles.results} aria-busy={busy}>
      {busy ? <section className={styles.panel}><LoadingState label="Searching authorized records…" /></section> : state.error ? <section className={`${styles.panel} ${styles.state}`}>
        <Search size={24} aria-hidden="true" /><h2>Search is unavailable.</h2>
        {state.error.planLimit ? <PlanLimitNotice recovery={state.error} /> : <p role="alert">{state.error.message}</p>}
        <button className={styles.secondary} type="button" onClick={retry}>Try again</button>
      </section> : !validSearch ? <section className={`${styles.panel} ${styles.state}`}>
        <Search size={26} aria-hidden="true" /><h2>{committedQuery ? "Try a shorter, clearer search." : "Who or what are you looking for?"}</h2>
        <p>{committedQuery ? "Enter between 2 and 160 characters to search the network." : "Start with a name, a skill like Python, or a topic like product design. Choose a category to narrow your results."}</p>
        <div className={styles.suggestions}>{["Python", "Product design", "Mentoring"].map((example) => <button type="button" className={styles.secondary} key={example} onClick={() => navigate({ query: example, type, page: 1 })}>Search {example}</button>)}</div>
      </section> : !count ? <section className={`${styles.panel} ${styles.state}`}>
        <Search size={26} aria-hidden="true" /><h2>No grounded result for “{committedQuery}”.</h2>
        <p>{page > 1 ? "There are no more results on this page. Go back to the previous page or try another search." : type === "all" ? "Try a broader keyword or check the spelling. Results only include records you can access." : `No ${labels[type].toLowerCase()} match this search. Try another category or a broader keyword.`}</p>
        {type !== "all" && page === 1 ? <button type="button" className={styles.secondary} onClick={() => navigate({ query: committedQuery, type: "all", page: 1 })}>Search all categories</button> : null}
      </section> : <>
        <p className={styles.summary} role="status">Showing {count} result{count === 1 ? "" : "s"} for <strong>“{committedQuery}”</strong>{type === "all" ? " across the network" : ` · ${labels[type]}`}</p>
        {shownGroups.map((group) => state.results[group].length ? <section className={styles.panel} key={group} aria-label={`${labels[group]} results`}>
          <header className={styles.groupHeading}><h2>{labels[group]} <span>{state.results[group].length} shown</span></h2>{type === "all" ? <button type="button" onClick={() => navigate({ query: committedQuery, type: group, page: 1 })}>See all <span className={styles.srOnly}>{labels[group].toLowerCase()}</span><ArrowRight size={13} aria-hidden="true" /></button> : null}</header>
          {state.results[group].map((item) => <SearchResult key={String(item.id)} group={group} item={item} />)}
        </section> : null)}
      </>}
      {!busy && !state.error && validSearch && type !== "all" && (page > 1 || state.hasMore) ? <nav className={styles.pagination} aria-label="Search result pages">
        <button type="button" className={styles.secondary} disabled={page <= 1} onClick={() => navigate({ ...criteria, page: page - 1 })}><ArrowLeft size={14} aria-hidden="true" />Previous</button>
        <span>Page {page}</span>
        <button type="button" className={styles.secondary} disabled={!state.hasMore} onClick={() => navigate({ ...criteria, page: page + 1 })}>Next<ArrowRight size={14} aria-hidden="true" /></button>
      </nav> : null}
    </div>
    <footer className={styles.privacy}><ShieldCheck size={15} aria-hidden="true" /><p>Privacy comes first. Hidden fields, blocked people, and restricted content stay out of search.</p><Link href="/settings?tab=privacy">Your privacy settings</Link></footer>
  </div>;
}
