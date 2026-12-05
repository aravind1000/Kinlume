"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Bookmark, Check, Flag, HandHeart, LoaderCircle, MessageCircle, ShieldCheck, Sparkles, Target, UserPlus, Wrench } from "lucide-react";
import { apiRequest, isUnauthorized, NexusApiError } from "./api-client";
import { adaptMatches } from "./data-adapters";
import { ResourceDialog } from "./resource-dialog";
import { relationshipTypes, type PersonRecommendation, type RelationshipType } from "./types";
import { Avatar, Button, EmptyState, LoadingState, Score, Tag } from "./ui";

type MatchViewer = { name: string; initials: string; contribution: string };

const relationshipLabels: Record<RelationshipType, string> = {
  FRIENDSHIP: "Friendship",
  MENTORSHIP: "Mentorship",
  ENTREPRENEURSHIP: "Entrepreneurship",
  JOB: "Job",
  COLLABORATION: "Collaboration",
  LEARNING: "Learning",
  LOCAL_ACTIVITY: "Local activity",
  TRAVEL: "Travel",
  NETWORKING: "Networking",
};

function adaptViewer(payload: unknown): MatchViewer | null {
  if (typeof payload !== "object" || payload === null) return null;
  const root = payload as Record<string, unknown>;
  const user = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : null;
  const profile = user && typeof user.profile === "object" && user.profile !== null ? user.profile as Record<string, unknown> : null;
  if (!profile || typeof profile.firstName !== "string") return null;
  const lastName = typeof profile.lastName === "string" ? profile.lastName : "";
  const skills = user && Array.isArray(user.skills) ? user.skills.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const link = item as Record<string, unknown>;
    const skill = typeof link.skill === "object" && link.skill !== null ? link.skill as Record<string, unknown> : null;
    return typeof skill?.name === "string" ? [skill.name] : [];
  }).slice(0, 3) : [];
  return {
    name: `${profile.firstName} ${lastName}`.trim(),
    initials: `${profile.firstName[0] ?? "K"}${lastName[0] ?? ""}`.toUpperCase(),
    contribution: skills.length ? skills.join(", ") : typeof profile.currentFocus === "string" ? profile.currentFocus : "Not shared",
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function safeAnonymousContext(person: PersonRecommendation): string {
  const publicContext = [...person.reasons.slice(0, 2), ...(person.potentialOutcome ? [person.potentialOutcome] : [])].join(" ").slice(0, 1_000);
  const withoutName = person.name.split(/\s+/).filter((part) => part.length > 1).reduce(
    (value, token) => value.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, "gi"), "this member"),
    publicContext,
  );
  return withoutName
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[contact removed]")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[contact removed]")
    .replace(/(^|\s)@[\w.-]{3,}/g, "$1[contact removed]")
    .replace(/(?:\+?\d[\s().-]*){7,}/g, "[contact removed]")
    .trim()
    .slice(0, 1_000);
}

export function MatchDetail({ matchId }: { matchId: string }) {
  const router = useRouter();
  const [person, setPerson] = useState<PersonRecommendation | null>(null);
  const [viewer, setViewer] = useState<MatchViewer | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [secondaryAction, setSecondaryAction] = useState<"save" | "pass" | null>(null);
  const [anonymousDialogOpen, setAnonymousDialogOpen] = useState(false);
  const [anonymousRelationshipType, setAnonymousRelationshipType] = useState<RelationshipType>("COLLABORATION");
  const [anonymousDuration, setAnonymousDuration] = useState<5 | 10 | 15 | 30>(5);
  const [anonymousContext, setAnonymousContext] = useState("");
  const [anonymousSubmitting, setAnonymousSubmitting] = useState(false);
  const [anonymousError, setAnonymousError] = useState("");
  const [anonymousSent, setAnonymousSent] = useState(false);
  const matchMutationLock = useRef(false);
  const anonymousSubmitLock = useRef(false);

  useEffect(() => {
    let active = true;
    Promise.allSettled([apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchId)}`), apiRequest<unknown>("/api/me")])
      .then(([matchResult, viewerResult]) => {
        if (!active) return;
        if (matchResult.status === "rejected") {
          if (isUnauthorized(matchResult.reason)) router.replace(`/login?next=/matches/${encodeURIComponent(matchId)}`);
          else {
            setError(matchResult.reason instanceof NexusApiError ? matchResult.reason.message : "This live match could not be loaded.");
            setLoading(false);
          }
          return;
        }
        if (typeof matchResult.value !== "object" || matchResult.value === null) {
          setError("The server returned an unexpected match response.");
          setLoading(false);
          return;
        }
        const root = matchResult.value as Record<string, unknown>;
        const nextPerson = adaptMatches([root.match])[0];
        if (!nextPerson) {
          setError("The server returned an incomplete match response.");
          setLoading(false);
          return;
        }
        setPerson(nextPerson);
        setReason(nextPerson.reasons[0] ? `I’d like to connect because ${nextPerson.reasons[0].toLowerCase()}.` : "");
        setAnonymousContext(safeAnonymousContext(nextPerson));
        setSaved(nextPerson.matchStatus === "SAVED");
        if (viewerResult.status === "fulfilled") setViewer(adaptViewer(viewerResult.value));
        setLoading(false);
      });
    return () => { active = false; };
  }, [matchId, router]);

  if (loading) return <div className="card"><LoadingState label="Loading this live match and its explanation…" /></div>;
  if (!person) return <div className="card"><EmptyState title="This match is unavailable." description={error || "It may have expired, been declined, or become ineligible under someone’s privacy settings."} /></div>;
  const matchedPerson = person;

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (matchMutationLock.current || anonymousSubmitLock.current || anonymousSent) return;
    matchMutationLock.current = true;
    setSubmitting(true);
    setError("");
    try {
      await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchedPerson.id)}/accept`, {
        method: "POST",
        body: JSON.stringify({
          relationshipType: "COLLABORATION",
          reason: reason || `I’d like to explore our shared interest in ${matchedPerson.tags[0] ?? "this work"}.`,
          message: message || undefined,
        }),
      });
      setSent(true);
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "We couldn't send this connection request.");
    } finally {
      matchMutationLock.current = false;
      setSubmitting(false);
    }
  }

  async function updateMatch(action: "save" | "pass") {
    if (matchMutationLock.current || anonymousSubmitLock.current || anonymousSent) return;
    matchMutationLock.current = true;
    setSecondaryAction(action);
    setError("");
    try {
      await apiRequest<unknown>(`/api/matches/${encodeURIComponent(matchedPerson.id)}/${action === "save" ? "save" : "decline"}`, { method: "POST" });
      if (action === "save") setSaved(true);
      else router.replace("/matches");
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : `This match could not be ${action === "save" ? "saved" : "passed"}.`);
    } finally {
      matchMutationLock.current = false;
      setSecondaryAction(null);
    }
  }

  async function requestAnonymousIntroduction(event: FormEvent) {
    event.preventDefault();
    if (matchMutationLock.current || anonymousSubmitLock.current || anonymousContext.trim().length < 10) return;
    anonymousSubmitLock.current = true;
    setAnonymousSubmitting(true);
    setAnonymousError("");
    try {
      const payload = await apiRequest<unknown>("/api/anonymous-introductions", {
        method: "POST",
        body: JSON.stringify({
          matchId: matchedPerson.id,
          relationshipType: anonymousRelationshipType,
          sharedContext: anonymousContext.trim(),
          durationMinutes: anonymousDuration,
        }),
      });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      const introduction = root && typeof root.introduction === "object" && root.introduction !== null ? root.introduction as Record<string, unknown> : null;
      if (!introduction || typeof introduction.id !== "string" || !introduction.id || introduction.status !== "PENDING") {
        throw new Error("The server returned an unexpected response. Your request was not marked as sent.");
      }
      setAnonymousSent(true);
      setAnonymousDialogOpen(false);
    } catch (requestError: unknown) {
      setAnonymousError(requestError instanceof NexusApiError
        ? requestError.message
        : requestError instanceof Error && requestError.message.startsWith("The server returned an unexpected response.")
          ? requestError.message
          : "The anonymous request could not be sent.");
    } finally {
      anonymousSubmitLock.current = false;
      setAnonymousSubmitting(false);
    }
  }

  function closeAnonymousDialog() {
    if (!anonymousSubmitLock.current) setAnonymousDialogOpen(false);
  }

  return <>
    <div className="match-detail-page">
      <Link href="/discover" className="back-link"><ArrowLeft size={15} /> Back to discovery</Link>
      <section className="match-hero">
        <div className="match-identity"><Avatar initials={viewer?.initials ?? "K"} name={viewer?.name ?? "You"} size="xl" /><span className="match-thread"><i /><Sparkles size={15} /><i /></span><Avatar initials={person.initials} name={person.name} accent={person.accent} size="xl" online={person.status === "online"} /></div>
        <span>You and {person.name.split(" ")[0]}</span>
        <h1>A reason to explore.</h1>
        <p>{person.headline}</p>
        <div className="match-score-line"><Score value={person.score} label="compatibility index" size="lg" /><span><strong>{person.score}/100 compatibility index</strong><small>{person.algorithmVersion ?? "Explainable matching"} · {person.evidenceCount ?? 0} of 9 factors available</small></span></div>
        <p>A compatibility index, not a success probability. {person.confidence !== undefined && person.confidence < 0.5 ? "Limited shared evidence: confirm goals, skills and availability before committing." : "Confirm skills, availability and mutual interest in conversation."}</p>
      </section>

      <div className="match-detail-grid">
        <div className="match-main-column">
          <section className="card match-reasons-card"><header><span><Sparkles size={16} /> Why Kinlume selected this match</span><Tag tone="green">Explainable</Tag></header><div className="detailed-reasons">{person.reasons.map((matchReason, index) => { const icons = [Target, Wrench, HandHeart, MessageCircle]; const Icon = icons[index] ?? Sparkles; return <article key={matchReason}><span><Icon size={18} /></span><div><small>Matching context</small><p>{matchReason}</p></div></article>; })}</div></section>
          <section className="card contribution-card"><header><h2>What each of you brings</h2><p>The match is strongest when value can move in both directions.</p></header><div><article><Avatar initials={viewer?.initials ?? "K"} name={viewer?.name ?? "You"} size="md" /><span><strong>You contribute</strong><p>{viewer?.contribution ?? "Your live profile context"}.</p></span></article><i><ArrowRight size={17} /></i><article><Avatar initials={person.initials} name={person.name} accent={person.accent} size="md" /><span><strong>{person.name.split(" ")[0]} contributes</strong><p>{person.canHelpWith}.</p></span></article></div></section>
          <section className="potential-card"><span><Target size={18} /></span><div><small>Potential outcome</small><h2>{person.potentialOutcome ?? "No potential outcome was provided."}</h2><p>{person.suggestedNextStep ?? "No suggested next step was provided."}</p></div></section>
          <section className="card safety-context"><ShieldCheck size={18} /><div><strong>A mutual introduction, not an open inbox.</strong><p>{person.name.split(" ")[0]} will see your reason and may accept, decline, or ask why. Messaging opens only after acceptance.</p></div></section>
        </div>

        <aside className="match-action-card card">
          {person.connectionState === "CONNECTED" ? <div className="request-sent"><Check size={21} /><h2>You’re connected.</h2><p>Your connection is active. Continue your conversation or share feedback.</p><Link href="/connections" className="button button-primary">Open Connections</Link></div>
            : person.connectionState === "INCOMING_PENDING" ? <div className="request-sent"><UserPlus size={21} /><h2>You have an incoming request.</h2><p>Review their note and choose whether to accept.</p><Link href="/connections" className="button button-primary">Review connection request</Link></div>
              : sent || person.connectionState === "OUTGOING_PENDING" ? <div className="request-sent"><span><Check size={21} /></span><h2>Request sent thoughtfully.</h2><p>{person.name.split(" ")[0]} received your reason and optional note. Kinlume will let you know when they respond.</p><Link href="/connections" className="button button-secondary">View sent requests</Link></div>
                : <form onSubmit={connect}>
                  <span className="eyebrow"><UserPlus size={13} /> Request an introduction</span>
                  <h2>Why would you like to meet?</h2>
                  <p>Specific context makes a better first impression than a generic request.</p>
                  <label><span>Your reason</span><textarea aria-label="Your reason" value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={500} placeholder={`I’d like to meet ${person.name.split(" ")[0]} because…`} required rows={4} /></label>
                  <label><span>Optional message</span><textarea aria-label="Optional message" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={1000} placeholder="A brief, human note…" rows={3} /></label>
                  {error ? <div className="form-notice error" role="alert">{error}</div> : null}
                  <Button className="match-connect-button" type="submit" disabled={submitting || secondaryAction !== null || anonymousSubmitting || anonymousSent}>{submitting ? <><LoaderCircle className="spin" size={15} /> Sending…</> : <>Connect with context <ArrowRight size={15} /></>}</Button>
                  {person.anonymousIntroductionAvailable ? anonymousSent
                    ? <div className="form-notice success" role="status"><Check size={15} /><span>Anonymous request sent.</span> It is waiting for the recipient to accept.</div>
                    : <Button type="button" variant="secondary" onClick={() => { if (matchMutationLock.current || anonymousSubmitLock.current || anonymousSent) return; setAnonymousError(""); setAnonymousDialogOpen(true); }} disabled={submitting || secondaryAction !== null || anonymousSubmitting}>Start anonymously</Button>
                    : null}
                  <div className="match-secondary-actions"><button type="button" onClick={() => updateMatch("save")} disabled={saved || secondaryAction !== null || anonymousSubmitting || anonymousSent}><Bookmark size={14} fill={saved ? "currentColor" : "none"} /> {saved ? "Saved" : secondaryAction === "save" ? "Saving…" : "Save"}</button><button type="button" onClick={() => updateMatch("pass")} disabled={secondaryAction !== null || anonymousSubmitting || anonymousSent}><span aria-hidden="true">×</span> {secondaryAction === "pass" ? "Passing…" : "Pass"}</button><Link href={`/report?user=${encodeURIComponent(person.receiverId ?? person.id)}`}><Flag size={13} /> Report</Link></div>
                </form>}
        </aside>
      </div>
    </div>

    {anonymousDialogOpen ? <ResourceDialog title="Start an anonymous introduction" description="Share bounded context before either person reveals their identity." onClose={closeAnonymousDialog} busy={anonymousSubmitting}>
      <form className="resource-form anonymous-introduction-form" onSubmit={requestAnonymousIntroduction}>
        <div className="anonymous-disclosure"><ShieldCheck size={18} /><p>The recipient must accept before a conversation exists. Identity remains hidden and only the approved context below is shown. Either person can decline, end, report, or block. Direct contact details are prohibited. Your selected 5–30 minute clock begins after acceptance.</p></div>
        <label><span>Purpose</span><select aria-label="Purpose" value={anonymousRelationshipType} onChange={(event) => setAnonymousRelationshipType(event.target.value as RelationshipType)}>{relationshipTypes.map((type) => <option key={type} value={type}>{relationshipLabels[type]}</option>)}</select></label>
        <label><span>Duration</span><select aria-label="Duration" value={anonymousDuration} onChange={(event) => setAnonymousDuration(Number(event.target.value) as 5 | 10 | 15 | 30)}>{[5, 10, 15, 30].map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</select></label>
        <label><span>Shared context</span><textarea aria-label="Shared context" value={anonymousContext} onChange={(event) => setAnonymousContext(event.target.value)} minLength={10} maxLength={1000} rows={5} required /></label>
        <small>Use only public, relevant context. Do not include names, contact details, precise locations, or private profile information.</small>
        {anonymousError ? <div className="form-notice error" role="alert">{anonymousError}</div> : null}
        <footer><Button type="button" variant="quiet" onClick={closeAnonymousDialog} disabled={anonymousSubmitting}>Cancel</Button><Button type="submit" disabled={anonymousSubmitting || anonymousContext.trim().length < 10}>{anonymousSubmitting ? "Sending…" : "Send anonymous request"}</Button></footer>
      </form>
    </ResourceDialog> : null}
  </>;
}
