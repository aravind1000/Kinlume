"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { z } from "zod";
import { useRouter } from "next/navigation";
import { Search, ShieldCheck, SlidersHorizontal, UsersRound, X } from "lucide-react";
import { apiRequest, isUnauthorized } from "./api-client";
import { adaptMatches } from "./data-adapters";
import type { PersonRecommendation } from "./types";
import { PersonCard } from "./cards";
import { Button, EmptyState, LoadingState } from "./ui";
import { PlanLimitNotice, recoveryFromError, type ErrorRecovery } from "./plan-limit-notice";
import styles from "./discovery-explorer.module.css";

const discoveryUsageSchema = z.object({ usage: z.object({ used: z.number().int().nonnegative(), remaining: z.number().int().nonnegative().nullable(), limit: z.number().int().nonnegative().nullable() }) });

export function DiscoveryExplorer({ matchesOnly = false, initialView = "recommended" }: { matchesOnly?: boolean; initialView?: "recommended" | "saved" }) {
  const router = useRouter();
  const [view, setView] = useState(initialView);
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PersonRecommendation[]>([]);
  const [usage, setUsage] = useState<z.infer<typeof discoveryUsageSchema>["usage"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState<"live" | "error">("live");
  const [error, setError] = useState<ErrorRecovery | null>(null);
  const [refresh, setRefresh] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const endpoint = view === "saved" ? "/api/matches?limit=20&view=saved" : matchesOnly ? "/api/matches?limit=20" : "/api/discover?limit=24";
    apiRequest<unknown>(endpoint)
      .then((payload) => {
        if (!active) return;
        const adapted = adaptMatches(payload);
        setPeople(adapted);
        const parsedUsage = discoveryUsageSchema.safeParse(payload);
        setUsage(parsedUsage.success ? parsedUsage.data.usage : null);
        setSource("live");
        setError(null);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (isUnauthorized(error)) {
          router.replace(`/login?next=${encodeURIComponent(`${matchesOnly ? "/matches" : "/discover"}${view === "saved" ? "?view=saved" : ""}`)}`);
          return;
        }
        setPeople([]);
        setUsage(null);
        setError(recoveryFromError(error, "Kinlume could not load live people, so no placeholder profiles were shown. Try the request again shortly."));
        setSource("error");
        setLoading(false);
      });
    return () => { active = false; };
  }, [matchesOnly, refresh, router, view]);

  function changeView(next: typeof view) {
    if (view === next) return;
    setView(next); setLoading(true); setError(null);
    router.replace(`${matchesOnly ? "/matches" : "/discover"}${next === "saved" ? "?view=saved" : ""}`, { scroll: false });
  }

  function search(event: FormEvent) {
    event.preventDefault();
    const normalized = query.trim();
    if (normalized.length < 2 || normalized.length > 160) return;
    router.push(`/search?q=${encodeURIComponent(normalized)}`);
  }

  const exhausted = view !== "saved" && usage?.limit !== null && usage?.limit !== undefined && usage.remaining === 0 && usage.used >= usage.limit;

  const collectionTabs = <div className="horizontal-tabs" role="group" aria-label="People collection"><button type="button" className={view === "recommended" ? "active" : ""} aria-pressed={view === "recommended"} onClick={() => changeView("recommended")}>Recommended</button><button type="button" className={view === "saved" ? "active" : ""} aria-pressed={view === "saved"} onClick={() => changeView("saved")}>Saved people</button></div>;
  const searchForm = <form className="discovery-search" role="search" aria-label="Search people" onSubmit={search}><Search size={17} aria-hidden="true" /><input ref={searchInput} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search people, skills, or interests" aria-label="Search the Kinlume network" maxLength={160} autoComplete="off" enterKeyHint="search" />{query ? <button type="button" className="discovery-search-clear" onClick={() => { setQuery(""); searchInput.current?.focus(); }} aria-label="Clear people search"><X size={16} aria-hidden="true" /></button> : null}<button type="submit" disabled={query.trim().length < 2 || query.trim().length > 160}>Search network</button></form>;

  return (
    <div className={`${matchesOnly ? "matches-page" : "discovery-page"} ${styles.explorer}`}>
      <header className="discovery-heading">
        <div>
          <h1>{matchesOnly ? "Your matches" : "Discover people"}</h1>
          <p>{matchesOnly ? "People selected for your goals. Find a reason to connect." : "A fresh perspective could be one connection away."}</p>
        </div>
        {matchesOnly ? (
          <Link className="discovery-profile-link" href="/connections"><UsersRound size={15} aria-hidden="true" />View connections</Link>
        ) : (
          <Link className="discovery-profile-link" href="/profile?edit=focus"><SlidersHorizontal size={15} aria-hidden="true" />Refine your profile</Link>
        )}
      </header>

      <section className="discovery-controls" aria-label="Find people">{searchForm}<div className="discovery-collections">{collectionTabs}<span className="discovery-consent"><ShieldCheck size={14} aria-hidden="true" />Connect on your terms</span></div></section>

      <section className="discovery-results" aria-label={view === "saved" ? "Saved people" : "Recommended people"} aria-busy={loading}>
        <header className="discovery-results-heading"><h2>{view === "saved" ? "People you saved" : matchesOnly ? "Matches worth a conversation" : "People you may want to meet"}</h2>{!loading && source === "live" ? <span role="status">{people.length} {people.length === 1 ? "person" : "people"}</span> : null}</header>
        {loading ? (
          <div className="card"><LoadingState label={matchesOnly ? "Loading your matches…" : "Comparing goals, abilities, intent, and timing…"} /></div>
        ) : source === "error" ? (
          <div className="card">
            <EmptyState
              title={matchesOnly ? "Matches are temporarily unavailable." : "Discovery is temporarily unavailable."}
              description={error?.planLimit ? "" : error?.message ?? "Kinlume could not load live people, so no placeholder profiles were shown. Try the request again shortly."}
              action={<>
                {error?.planLimit ? <PlanLimitNotice recovery={error} /> : null}
                <Button onClick={() => { setError(null); setLoading(true); setRefresh((value) => value + 1); }}>Try again</Button>
              </>}
            />
          </div>
        ) : people.length ? (
          <div className="person-grid">
            {people.map((person) => (
              <PersonCard
                key={`${view}-${person.id}`}
                person={person}
                presentation="discovery"
                onSaveChange={(saved) => { if (view === "saved" && !saved) setPeople((current) => current.filter((item) => item.id !== person.id)); }}
                onDismiss={() => setPeople((current) => current.filter((item) => item.id !== person.id))}
              />
            ))}
          </div>
        ) : (
          <div className="card">
            <EmptyState
              title={exhausted ? "You have reached today's discovery limit." : view === "saved" ? "Your saved collection is clear." : "I don’t have a strong match yet."}
              description={exhausted ? `You have used ${usage!.used} of ${usage!.limit} discoveries. Your allowance resets at 00:00 UTC. Saved people remain available.` : view === "saved" ? "Save someone from your recommendations to return when the timing is right. Only profiles you can still access appear here." : "Give Kinlume more context by adding what you’re building or changing your current focus."}
              action={exhausted ? <><Button onClick={() => changeView("saved")}>View saved people</Button><Link className="button button-secondary" href="/billing">View plans</Link></> : view === "saved" ? <Button onClick={() => changeView("recommended")}>Explore recommendations</Button> : <Button onClick={() => router.push("/profile?edit=focus")}>Improve my signals</Button>}
            />
          </div>
        )}
      </section>
    </div>
  );
}
