"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Bookmark, BrainCircuit, Check, ChevronRight, HandHeart, MapPin, Network, Plus, RefreshCw, Rocket, Rss, Sparkles, Target, UsersRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { adaptCircles, adaptMatches, adaptOpportunities } from "./data-adapters";
import { adaptJourneys, type JourneySummary } from "./journey-data";
import type { CircleSummary, OpportunitySummary, PersonRecommendation } from "./types";
import { Avatar, Button, EmptyState, Eyebrow, LinkButton, LoadingState, Score, SectionHeading, Tag } from "./ui";
import { OpportunityCard, PersonCard } from "./cards";
import { HomeOverview } from "./home-overview";
import styles from "./home-dashboard.module.css";

type Viewer = { id: string; firstName: string; initials: string; currentFocus?: string };
type ConstellationPreview = { id: string; objective: string; members: string[] };

function viewerFrom(value: unknown): Viewer | null {
  if (typeof value !== "object" || value === null) return null;
  const root = value as Record<string, unknown>; const user = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : null; const profile = user && typeof user.profile === "object" && user.profile !== null ? user.profile as Record<string, unknown> : null;
  if (!profile || typeof user?.id !== "string" || typeof profile.firstName !== "string") return null;
  const lastName = typeof profile.lastName === "string" ? profile.lastName : "";
  return { id: user.id, firstName: profile.firstName, initials: `${profile.firstName[0] ?? "K"}${lastName[0] ?? ""}`.toUpperCase(), currentFocus: typeof profile.currentFocus === "string" ? profile.currentFocus : undefined };
}

function ownedJourneysFrom(payload: unknown): JourneySummary[] {
  const root = payload as { user?: Record<string, unknown> };
  const user = root?.user;
  if (!user || !Array.isArray(user.journeys)) return [];
  const journeys = user.journeys.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const journey = item as Record<string, unknown>;
    return journey.status === "ACTIVE" ? [{ ...journey, user: { id: user.id, profile: user.profile } }] : [];
  });
  return adaptJourneys({ journeys });
}

function constellationFrom(value: unknown): ConstellationPreview | null {
  if (typeof value !== "object" || value === null) return null;
  const root = value as Record<string, unknown>; const list = Array.isArray(root.constellations) ? root.constellations : []; const first = typeof list[0] === "object" && list[0] !== null ? list[0] as Record<string, unknown> : null;
  if (!first || typeof first.id !== "string" || typeof first.objective !== "string") return null;
  const members = (Array.isArray(first.members) ? first.members : []).flatMap((item) => { if (typeof item !== "object" || item === null) return []; const member = item as Record<string, unknown>; const user = typeof member.user === "object" && member.user !== null ? member.user as Record<string, unknown> : null; const profile = user && typeof user.profile === "object" && user.profile !== null ? user.profile as Record<string, unknown> : null; if (!profile || typeof profile.firstName !== "string") return []; return [`${profile.firstName[0] ?? ""}${typeof profile.lastName === "string" ? profile.lastName[0] ?? "" : ""}`.toUpperCase()]; });
  return { id: first.id, objective: first.objective, members };
}

export function HomeDashboard() {
  const [viewer, setViewer] = useState<Viewer | null>(null); const [matches, setMatches] = useState<PersonRecommendation[]>([]); const [opportunities, setOpportunities] = useState<OpportunitySummary[]>([]); const [circles, setCircles] = useState<CircleSummary[]>([]); const [journeys, setJourneys] = useState<JourneySummary[]>([]); const [constellation, setConstellation] = useState<ConstellationPreview | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [refresh, setRefresh] = useState(0); const [savedMatchId, setSavedMatchId] = useState<string | null>(null); const [matchAction, setMatchAction] = useState<"save" | "pass" | null>(null); const [matchActionError, setMatchActionError] = useState("");

  const [profilePayload, setProfilePayload] = useState<unknown>(null);
  const [upcomingEvents, setUpcomingEvents] = useState<unknown>(null);
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const [sectionStates, setSectionStates] = useState<Partial<Record<"recommendations" | "opportunities" | "circles" | "constellations" | "events", { generation: number; status: "ready" | "error" }>>>({});
  const sectionNames = ["recommendations", "opportunities", "circles", "constellations", "events"] as const;
  const pendingSections = sectionNames.filter((name) => sectionStates[name]?.generation !== refresh);
  const unavailableSections = sectionNames.filter((name) => sectionStates[name]?.generation === refresh && sectionStates[name]?.status === "error");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const request = (url: string) => apiRequest<unknown>(url, { signal: controller.signal });
    const profileRequest = request("/api/me");
    void profileRequest.then((payload) => {
      if (!active || controller.signal.aborted) return;
      const parsedViewer = viewerFrom(payload);
      if (!parsedViewer) throw new Error("Your profile could not be loaded.");
      setViewer(parsedViewer);
      setProfilePayload(payload);
      setJourneys(ownedJourneysFrom(payload));
      setError("");
      setLoading(false);
    }).catch((requestError: unknown) => {
      if (!active) return;
      setError(requestError instanceof NexusApiError ? requestError.message : "Your profile could not be loaded. Please try again.");
      setLoading(false);
      controller.abort();
    });

    function loadOptional<T>(name: "recommendations" | "opportunities" | "circles" | "constellations" | "events", promise: Promise<T>, update: (payload: T) => void) {
      void promise.then((payload) => {
        if (!active || controller.signal.aborted) return;
        update(payload);
        setSectionStates((current) => ({ ...current, [name]: { generation: refresh, status: "ready" } }));
      }).catch(() => {
        if (!active || controller.signal.aborted) return;
        setSectionStates((current) => ({ ...current, [name]: { generation: refresh, status: "error" } }));
      });
    }
    loadOptional("recommendations", request("/api/discover?view=recommended&limit=6"), (payload) => setMatches(adaptMatches(payload)));
    loadOptional("opportunities", Promise.all([request("/api/opportunities?limit=4"), profileRequest]), ([payload, profile]) => setOpportunities(adaptOpportunities(payload, viewerFrom(profile)?.id)));
    loadOptional("circles", request("/api/circles?limit=4"), (payload) => setCircles(adaptCircles(payload)));
    loadOptional("constellations", request("/api/constellations?limit=1"), (payload) => setConstellation(constellationFrom(payload)));
    loadOptional("events", request("/api/events?view=attending&limit=3"), setUpcomingEvents);
    return () => { active = false; controller.abort(); };
  }, [refresh]);
  if (loading) return <div className="card"><LoadingState label="Building today’s Kinlume from your live identity graph…" /></div>;
  if (error) return <div className="card"><EmptyState title="Your Kinlume is temporarily out of reach." description={error} action={<Button onClick={() => { setLoading(true); setRefresh((value) => value + 1); }}><RefreshCw size={15} /> Try again</Button>} /></div>;

  const today = matches[0]; const helpPeople = matches.slice(1, 4); const suggestedCircle = circles.find((circle) => !circle.joined) ?? circles[0]; const now = new Date(); const dayLabel = new Intl.DateTimeFormat("en", { weekday: "long" }).format(now); const greeting = now.getHours() < 12 ? "Good morning" : now.getHours() < 18 ? "Good afternoon" : "Good evening"; const todaySaved = today?.matchStatus === "SAVED" || savedMatchId === today?.id;

  async function updateToday(action: "save" | "pass") {
    if (!today) return; setMatchAction(action); setMatchActionError("");
    try { await apiRequest<unknown>(`/api/matches/${encodeURIComponent(today.id)}/${action === "save" ? "save" : "decline"}`, { method: "POST" }); if (action === "save") setSavedMatchId(today.id); else setMatches((items) => items.filter((item) => item.id !== today.id)); }
    catch (requestError: unknown) { setMatchActionError(requestError instanceof NexusApiError ? requestError.message : `This match could not be ${action === "save" ? "saved" : "passed"}.`); }
    finally { setMatchAction(null); }
  }

  return <div className={`home-dashboard ${styles.dashboard}`}>
    <header className="home-welcome">
      <div>
        <Eyebrow icon={false}>{dayLabel} · Your network, distilled</Eyebrow>
        <h1>{greeting}, {viewer?.firstName ?? "there"}.</h1>
        <p>{viewer?.currentFocus ? <>Your focus <span aria-hidden="true">/</span> <strong>{viewer.currentFocus}</strong></> : "Add your current focus to make every recommendation more precise."}</p>
      </div>
      <div className={styles.welcomeActions} role="group" aria-label="Home shortcuts">
        <LinkButton href="/feed" variant="secondary"><Rss size={16} aria-hidden="true" /> Open feed</LinkButton>
        <LinkButton href="/agent" variant="secondary"><BrainCircuit size={16} aria-hidden="true" /> Ask Kinlume</LinkButton>
      </div>
    </header>
    {unavailableSections.length ? <div className="form-notice" role="status"><span>Some sections couldn’t load: {unavailableSections.join(", ")}. Your other sections are still available.</span><Button variant="quiet" onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={14} /> Retry sections</Button></div> : null}


    <div className="home-feature-grid">
      {pendingSections.includes("recommendations") ? <section className="card"><LoadingState label="Loading recommendations…" /></section> : unavailableSections.includes("recommendations") ? <section className="card"><EmptyState title="Recommendations couldn’t load." description="Your profile is safe. Retry the recommendations when you’re ready." action={<Button variant="secondary" onClick={() => setRefresh((value) => value + 1)}>Retry recommendations</Button>} /></section> : today ? (
        <section className="today-nexus" aria-label="Today's connection">
          <div className="today-topline"><Eyebrow>Today&apos;s Kinlume · 1 of {matches.length}</Eyebrow><span>A connection worth exploring</span></div>
          <div className="today-grid">
            <div className="today-person">
              <div className="today-person-head">
                <Avatar initials={today.initials} name={today.name} accent={today.accent} size="xl" loading="eager" src={today.avatarUrl !== failedPhoto ? today.avatarUrl : undefined} onPhotoError={() => setFailedPhoto(today.avatarUrl ?? null)} />
                <div><h2>{today.name}</h2><p>{today.headline}</p><small><MapPin size={12} aria-hidden="true" /> {today.location}</small></div>
                <Score value={today.score} size="lg" />
              </div>
              <div className="today-tags">{today.tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</div>
              <div className="today-contribution-grid">
                <div><span><Rocket size={14} aria-hidden="true" /> Currently building</span><p>{today.building}</p></div>
                <div><span><HandHeart size={14} aria-hidden="true" /> Can help with</span><p>{today.canHelpWith}</p></div>
              </div>
            </div>
            <div className="today-why">
              <h3 className="today-why-label"><Sparkles size={15} aria-hidden="true" /> Why this match?</h3>
              {today.reasons.length ? <ol>{today.reasons.slice(0, 4).map((reason, index) => <li key={`${reason}-${index}`}><span aria-hidden="true"><Check size={12} /></span><p>{reason}</p></li>)}</ol> : <p className="muted-copy">No explanation was returned for this match.</p>}
              <div className="potential-outcome"><span>Potential outcome</span><p>{today.potentialOutcome ?? "No potential outcome was provided."}</p></div>
              {matchActionError ? <p className="inline-error" role="alert">{matchActionError}</p> : null}
              <div className="today-actions">
                <Link href={`/matches/${today.id}`} className="button button-primary">Discover this connection <ArrowRight size={15} aria-hidden="true" /></Link>
                <Button variant="secondary" onClick={() => updateToday("save")} disabled={matchAction !== null || todaySaved}><Bookmark size={14} aria-hidden="true" />{todaySaved ? "Saved" : matchAction === "save" ? "Saving…" : "Save for later"}</Button>
                <Button variant="quiet" onClick={() => updateToday("pass")} disabled={matchAction !== null}>{matchAction === "pass" ? "Passing…" : "Pass"}</Button>
              </div>
            </div>
          </div>
        </section>
      ) : <section className="card"><EmptyState title="I don’t have a strong match yet." description="Add what you’re building or looking for, and Kinlume will recompute a smaller, stronger set." action={<LinkButton href="/profile?edit=focus">Improve my profile signals</LinkButton>} /></section>}
      <HomeOverview profile={profilePayload} events={upcomingEvents} eventsUnavailable={unavailableSections.includes("events")} eventsPending={pendingSections.includes("events")} />
    </div>

    <div className="dashboard-columns"><div className="dashboard-primary">
      <section className="dashboard-section"><SectionHeading title="Opportunities for you" description="Ranked by your goals, skills, and current availability." href="/opportunities" />{pendingSections.includes("opportunities") ? <div className="card"><LoadingState label="Loading opportunities…" /></div> : opportunities.length ? <div className="opportunity-list compact-list">{opportunities.slice(0, 3).map((opportunity) => <OpportunityCard key={opportunity.id} opportunity={opportunity} compact />)}</div> : <div className="card"><EmptyState title={unavailableSections.includes("opportunities") ? "Opportunities couldn’t load." : "No relevant opportunities right now."} description={unavailableSections.includes("opportunities") ? "Use Retry sections above to load opportunities again." : "Kinlume will surface one when the objective, skills, and timing are strong enough."} /></div>}</section>
      <section className="dashboard-section"><SectionHeading title="People you can help" description="Their public needs overlap with abilities you offered." href="/discover" />{pendingSections.includes("recommendations") ? <div className="card"><LoadingState label="Loading people you can help…" /></div> : helpPeople.length ? <div className="people-help-list">{helpPeople.map((person) => <PersonCard key={person.id} person={person} compact />)}</div> : <div className="card"><EmptyState title={unavailableSections.includes("recommendations") ? "People recommendations couldn’t load." : "No reciprocal matches yet."} description={unavailableSections.includes("recommendations") ? "Use Retry sections above to load recommendations again." : "Add a specific offer to help Kinlume find someone who needs exactly what you bring."} /></div>}</section>
      <section className="dashboard-section"><SectionHeading title="Your active journeys" description="Progress that gives future connections useful context." href="/journeys" action="Open Journeys" />{journeys.length ? <div className="home-journeys">{journeys.slice(0, 2).map((journey) => <article className="journey-row" key={journey.id}><div className="journey-icon"><BookOpen size={20} /></div><div className="journey-copy"><span>{journey.type.toLowerCase()}</span><h3><Link href={`/journeys/${encodeURIComponent(journey.id)}`}>{journey.title}</Link></h3><p>{journey.latestPost?.body ?? journey.description}</p></div>{journey.latestPost?.progress !== undefined ? <strong>{journey.latestPost.progress}%</strong> : null}</article>)}</div> : <div className="journey-row journey-empty"><div className="journey-icon"><BookOpen size={20} /></div><div className="journey-copy"><h3>Document something you’re becoming.</h3><p>Start a Journey around a project, learning goal, or transition.</p></div><LinkButton href="/journeys" variant="secondary"><Plus size={14} /> Start a Journey</LinkButton></div>}</section>
    </div>

    <aside className="dashboard-secondary">
      {pendingSections.includes("constellations") ? <section className="card"><LoadingState label="Loading your Constellations…" /></section> : unavailableSections.includes("constellations") ? <section className="card"><EmptyState title="Constellations couldn’t load." description="Your saved teams will be available when this section reconnects." action={<LinkButton href="/constellations" variant="secondary">Open Constellations</LinkButton>} /></section> : constellation ? <section className="radar-card"><div className="radar-visual"><span className="radar-ring r1" /><span className="radar-ring r2" /><span className="radar-ring r3" />{constellation.members.slice(0, 4).map((initials, index) => <i className={`radar-node n${index + 1}`} key={`${initials}-${index}`}>{initials}</i>)}<strong><Network size={19} /></strong></div><Eyebrow>Constellation radar</Eyebrow><h3>{constellation.objective}</h3><p>This saved group is connected to a concrete shared objective.</p><Link href={`/constellations/${constellation.id}`} className="text-link">Open this constellation <ArrowRight size={14} /></Link></section> : <section className="radar-card radar-empty"><span className="feature-icon"><Network size={20} /></span><Eyebrow>Constellation radar</Eyebrow><h3>No active constellation yet.</h3><p>Describe an objective and the Human Compiler can find complementary roles from real Kinlume members.</p><Link href="/compiler" className="text-link">Build a candidate team <ArrowRight size={14} /></Link></section>}
      {pendingSections.includes("circles") ? <section className="card"><LoadingState label="Loading your Circles…" /></section> : unavailableSections.includes("circles") ? <section className="card"><EmptyState title="Circles couldn’t load." description="Open Circles or retry the section to reconnect." action={<LinkButton href="/circles" variant="secondary">Open Circles</LinkButton>} /></section> : suggestedCircle ? <section className="suggested-circle-card"><span className="circle-symbol circle-symbol-green"><UsersRound size={20} /><i /><i /><i /></span><div><Eyebrow>Suggested Circle</Eyebrow><h3>{suggestedCircle.name}</h3><p>{suggestedCircle.description}</p><div><strong>{suggestedCircle.members.toLocaleString()}</strong> members{suggestedCircle.activeToday > 0 ? <> · <i /> {suggestedCircle.activeToday} active</> : null}</div><Link href={`/circles/${suggestedCircle.id}`} className="button button-secondary">See why it fits <ChevronRight size={14} /></Link></div></section> : null}
      <section className="suggested-actions-card"><SectionHeading title="Useful next actions" /><Link href="/profile?edit=focus"><span><Target size={16} /></span><p><strong>Clarify your current focus</strong><small>Better context produces fewer, stronger matches</small></p><ChevronRight size={15} /></Link><Link href="/matches"><span><Sparkles size={16} /></span><p><strong>Review your live matches</strong><small>Choose people with a clear reciprocal reason</small></p><ChevronRight size={15} /></Link><Link href="/agent"><span><BrainCircuit size={16} /></span><p><strong>Ask for a serendipitous match</strong><small>Move one step outside your usual bubble</small></p><ChevronRight size={15} /></Link></section>
    </aside></div>
  </div>;
}
