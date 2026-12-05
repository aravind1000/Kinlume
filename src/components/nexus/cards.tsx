"use client";

import { FormEvent, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bookmark,
  CalendarDays,
  Check,
  ChevronRight,
  Clock,
  EyeOff,
  Flag,
  Globe2,
  LoaderCircle,
  MapPin,
  Sparkles,
  UserPlus,
  UsersRound
} from "lucide-react";
import type { CircleSummary, OpportunitySummary, PersonRecommendation } from "./types";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button, Score, Tag } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import applicationStyles from "./opportunity-application.module.css";
import discoveryStyles from "./discovery-person-card.module.css";
import circleStyles from "./circle-card.module.css";

function ConnectionDialog({ person, onClose, onSent }: { person: PersonRecommendation; onClose: () => void; onSent: () => void }) {
  const formId = useId();
  const submittingRef = useRef(false);
  const [reason, setReason] = useState(`I’d like to connect because our work around ${person.tags[0] ?? "a shared goal"} seems meaningfully complementary.`);
  const [message, setMessage] = useState("");
  const [relationshipType, setRelationshipType] = useState("COLLABORATION");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submittingRef.current || reason.trim().length < 10) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      await apiRequest<unknown>(`/api/matches/${encodeURIComponent(person.id)}/accept`, {
        method: "POST",
        body: JSON.stringify({ relationshipType, reason: reason.trim(), message: message.trim() || undefined })
      });
      onSent();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "We couldn't send the request. Please try again.");
      setSubmitting(false);
      submittingRef.current = false;
    }
  }

  return (
    <ResourceDialog title={`Connect with ${person.name}`} description="A short, specific note makes a better introduction." onClose={onClose} busy={submitting}>
      <form className={`resource-form ${discoveryStyles.connectionForm}`} onSubmit={submit}>
        {person.reasons[0] ? <div className="connection-context"><Sparkles size={16} aria-hidden="true" /><p><strong>Useful common ground</strong>{person.reasons[0]}</p></div> : null}
        <label><span>Relationship type</span><select value={relationshipType} onChange={(event) => setRelationshipType(event.target.value)} disabled={submitting}><option value="COLLABORATION">Collaboration</option><option value="MENTORSHIP">Mentorship</option><option value="ENTREPRENEURSHIP">Entrepreneurship</option><option value="LEARNING">Learning</option><option value="FRIENDSHIP">Friendship</option><option value="NETWORKING">Professional networking</option></select></label>
        <label><span>Why would you like to meet? <b>*</b></span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={10} maxLength={500} required rows={3} aria-describedby={`${formId}-reason-hint`} disabled={submitting} /></label>
        <small id={`${formId}-reason-hint`}>{reason.length}/500 · This helps {person.name.split(" ")[0]} decide with context.</small>
        <label><span>Optional personal note</span><textarea value={message} onChange={(event) => setMessage(event.target.value)} maxLength={1000} placeholder="Add something specific that makes this introduction feel human…" rows={3} disabled={submitting} /></label>
        {error ? <div className="form-notice error" role="alert">{error}</div> : null}
        <footer><Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button><Button type="submit" disabled={submitting || reason.trim().length < 10}>{submitting ? <><LoaderCircle className="spin" size={15} /> Sending…</> : <><UserPlus size={15} /> Send request</>}</Button></footer>
      </form>
    </ResourceDialog>
  );
}

function OpportunityApplicationDialog({ opportunity, onClose, onApplied }: { opportunity: OpportunitySummary; onClose: () => void; onApplied: () => void }) {
  const messageId = useId();
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await apiRequest<unknown>(`/api/opportunities/${encodeURIComponent(opportunity.id)}/apply`, {
        method: "POST",
        body: JSON.stringify({ message: message.trim() || undefined })
      });
      onApplied();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Application could not be sent.");
      setSubmitting(false);
    }
  }

  return <ResourceDialog title={`Apply to ${opportunity.title}`} description="Start a useful conversation about what you can bring to this opportunity." onClose={onClose} busy={submitting}>
      <form className={`resource-form ${applicationStyles.application}`} onSubmit={submit}>
        <div className={applicationStyles.context}>
          <span className={applicationStyles.contextLabel}>About this opportunity</span>
          <p>{opportunity.description}</p>
          <div><span><MapPin size={14} aria-hidden="true" />{opportunity.location}</span><span><CalendarDays size={14} aria-hidden="true" />{opportunity.deadline}</span></div>
        </div>
        <label htmlFor={messageId}><span>Message to {opportunity.organization} · optional</span></label>
        <textarea id={messageId} value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000} placeholder="Share the specific experience, availability, or question that makes this worth discussing." aria-describedby={`${messageId}-hint ${messageId}-count`} rows={5} disabled={submitting} />
        <div className={applicationStyles.hint}><small id={`${messageId}-hint`}>A little context helps the creator get to know you.</small><small id={`${messageId}-count`}>{message.length}/2000</small></div>
        {error ? <div className="form-notice error" role="alert">{error}</div> : null}
        <footer><Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button><Button type="submit" disabled={submitting}>{submitting ? <><LoaderCircle className="spin" size={15} /> Sending…</> : <>Send application <ArrowRight size={15} /></>}</Button></footer>
      </form>
    </ResourceDialog>;
}

export function PersonCard({ person, compact = false, presentation = "default", onSaveChange, onDismiss }: { person: PersonRecommendation; compact?: boolean; presentation?: "default" | "discovery"; onSaveChange?: (saved: boolean) => void; onDismiss?: () => void }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [saved, setSaved] = useState(person.matchStatus === "SAVED");
  const [busyAction, setBusyAction] = useState<"save" | "hide" | null>(null);
  const [actionError, setActionError] = useState("");
  const [failedAvatar, setFailedAvatar] = useState<string | undefined>();

  async function saveMatch() {
    if (busyAction) return;
    setBusyAction("save");
    setActionError("");
    try {
      await apiRequest<unknown>(`/api/matches/${encodeURIComponent(person.id)}/save`, { method: saved ? "DELETE" : "POST" });
      setSaved(!saved);
      onSaveChange?.(!saved);
    } catch (requestError: unknown) {
      setActionError(requestError instanceof NexusApiError ? requestError.message : "This match could not be saved.");
    } finally {
      setBusyAction(null);
    }
  }

  async function hideMatch() {
    if (busyAction) return;
    setBusyAction("hide");
    setActionError("");
    try {
      await apiRequest<unknown>(`/api/matches/${encodeURIComponent(person.id)}/decline`, { method: "POST" });
      setHidden(true);
      onDismiss?.();
    } catch (requestError: unknown) {
      setActionError(requestError instanceof NexusApiError ? requestError.message : "This match could not be hidden.");
      setBusyAction(null);
    }
  }

  if (hidden) return null;

  if (presentation === "discovery") {
    const matchHref = `/matches/${encodeURIComponent(person.id)}`;
    const score = Number.isFinite(person.score) ? Math.min(100, Math.max(0, Math.round(person.score))) : 0;
    const requested = sent || person.connectionState === "OUTGOING_PENDING";
    const connected = person.connectionState === "CONNECTED";
    const unavailable = person.connectionState === "BLOCKED" || person.connectionState === "DISMISSED";
    return (
      <article className={`person-card ${discoveryStyles.card}`} data-presentation="discovery" aria-label={person.name}>
        <div className={discoveryStyles.utilities}>
          <span className={discoveryStyles.score} aria-label={`${score} out of 100 match`}><Sparkles size={12} aria-hidden="true" />{score}% match</span>
          <div>
            <button type="button" className={discoveryStyles.utility} onClick={saveMatch} disabled={busyAction !== null} aria-label={saved ? `Unsave ${person.name}` : `Save ${person.name}`} aria-pressed={saved}>{busyAction === "save" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Bookmark size={15} fill={saved ? "currentColor" : "none"} aria-hidden="true" />}</button>
            <button type="button" className={discoveryStyles.utility} onClick={hideMatch} disabled={busyAction !== null} aria-label={`Hide ${person.name}`}>{busyAction === "hide" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}</button>
          </div>
        </div>
        <div className={discoveryStyles.identity}>
          <Avatar initials={person.initials} name={person.name} accent={person.accent} size="lg" src={failedAvatar === person.avatarUrl ? undefined : person.avatarUrl} onPhotoError={() => setFailedAvatar(person.avatarUrl)} />
          <h3><Link href={matchHref}>{person.name}</Link></h3>
          <p className={discoveryStyles.headline}>{person.headline}</p>
          <span className={discoveryStyles.location}><MapPin size={12} aria-hidden="true" />{person.location}</span>
        </div>
        {person.tags.length ? <div className={discoveryStyles.skills} aria-label="Relevant skills">{person.tags.slice(0, 2).map((tag) => <span key={tag}>{tag}</span>)}</div> : null}
        {person.reasons[0] ? <p className={discoveryStyles.reason}><Sparkles size={13} aria-hidden="true" /><span><strong>Why you should meet: </strong>{person.reasons[0]}</span></p> : null}
        {actionError ? <p className="inline-error" role="alert">{actionError}</p> : null}
        <footer className={discoveryStyles.footer}>
          <div className={discoveryStyles.actions}>
            {person.connectionState === "INCOMING_PENDING" ? <Link href="/connections" className={`button button-secondary ${discoveryStyles.connect}`}>Review request</Link> : <Button type="button" variant="secondary" className={discoveryStyles.connect} onClick={() => setDialogOpen(true)} disabled={requested || connected || unavailable}>{connected ? <><Check size={14} aria-hidden="true" /> Connected</> : requested ? <><Check size={14} aria-hidden="true" /> Request sent</> : unavailable ? "Unavailable" : <><UserPlus size={14} aria-hidden="true" /> Connect</>}</Button>}
            <Link href={matchHref} className={discoveryStyles.detail}>View match<ChevronRight size={13} aria-hidden="true" /></Link>
          </div>
          <Link className={discoveryStyles.report} href={`/report?user=${encodeURIComponent(person.receiverId ?? person.id)}`} aria-label={`Report ${person.name}`}><Flag size={11} aria-hidden="true" />Report</Link>
        </footer>
        {dialogOpen ? <ConnectionDialog person={person} onClose={() => setDialogOpen(false)} onSent={() => { setSent(true); setDialogOpen(false); }} /> : null}
      </article>
    );
  }

  return (
    <article className={`person-card${compact ? " compact" : ""}`}>
      <div className="person-card-top">
        <Avatar initials={person.initials} name={person.name} accent={person.accent} size={compact ? "md" : "lg"} online={person.status === "online"} />
        <div className="person-card-identity"><Link href={`/matches/${person.id}`}>{person.name}</Link><p>{person.headline}</p><span><MapPin size={12} /> {person.location}</span></div>
        <Score value={person.score} size={compact ? "sm" : "md"} />
      </div>
      {!compact ? (
        <>
          <div className="person-card-tags">{person.tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</div>
          <dl className="person-signal-list">
            <div><dt>Building</dt><dd>{person.building}</dd></div>
            <div><dt>Looking for</dt><dd>{person.lookingFor}</dd></div>
            <div><dt>Can help with</dt><dd>{person.canHelpWith}</dd></div>
          </dl>
          <div className="why-meet"><Sparkles size={15} /><div><strong>Why you should meet</strong><p>{person.reasons[0]}</p></div></div>
        </>
      ) : null}
      {actionError ? <p className="inline-error" role="alert">{actionError}</p> : null}
      <footer className="person-card-actions">
        <Button type="button" onClick={() => setDialogOpen(true)} disabled={sent}>{sent ? <><Check size={15} /> Request sent</> : <><UserPlus size={15} /> Connect</>}</Button>
        <Link href={`/matches/${person.id}`} className="button button-secondary">View match <ChevronRight size={15} /></Link>
        {!compact ? <div className="person-secondary-actions">
          <button className={`card-action-icon${saved ? " saved" : ""}`} type="button" onClick={saveMatch} disabled={busyAction !== null} aria-label={saved ? `Unsave ${person.name}` : `Save ${person.name}`} aria-pressed={saved}><Bookmark size={16} fill={saved ? "currentColor" : "none"} /></button>
          <button className="card-action-icon" type="button" onClick={hideMatch} disabled={busyAction !== null} aria-label={`Hide ${person.name}`}>{busyAction === "hide" ? <LoaderCircle className="spin" size={16} /> : <EyeOff size={16} />}</button>
          <Link className="card-action-icon" href={`/report?user=${encodeURIComponent(person.receiverId ?? person.id)}`} aria-label={`Report ${person.name}`}><Flag size={15} /></Link>
        </div> : null}
      </footer>
      {dialogOpen ? <ConnectionDialog person={person} onClose={() => setDialogOpen(false)} onSent={() => { setSent(true); setDialogOpen(false); }} /> : null}
    </article>
  );
}

export function OpportunityCard({ opportunity, compact = false, onSaveChange }: { opportunity: OpportunitySummary; compact?: boolean; onSaveChange?: (saved: boolean) => void }) {
  const [saved, setSaved] = useState(Boolean(opportunity.saved));
  const [applied, setApplied] = useState(Boolean(opportunity.applied));
  const [error, setError] = useState("");
  const [busyAction, setBusyAction] = useState<"save" | null>(null);
  const [applicationOpen, setApplicationOpen] = useState(false);

  async function save() {
    if (busyAction || opportunity.owner) return;
    setBusyAction("save");
    setError("");
    try {
      await apiRequest<unknown>(`/api/opportunities/${encodeURIComponent(opportunity.id)}/save`, { method: saved ? "DELETE" : "POST" });
      setSaved(!saved);
      onSaveChange?.(!saved);
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Opportunity could not be saved.");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <article className={`opportunity-card${compact ? " compact" : ""}`}>
      <header className="opportunity-card-header"><div className="opportunity-card-badges"><Tag tone="green">{compact ? opportunity.type : opportunity.type.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase())}</Tag>{opportunity.owner ? <Tag>Your listing</Tag> : opportunity.match > 0 ? <span className="match-label"><Sparkles size={12} aria-hidden="true" /> {opportunity.match}% relevant</span> : null}</div>{!opportunity.owner ? <button type="button" className={`opportunity-save${saved ? " saved" : ""}`} onClick={save} disabled={busyAction !== null} aria-label={busyAction === "save" ? "Updating saved opportunity" : saved ? "Unsave opportunity" : "Save opportunity"} aria-pressed={saved}>{busyAction === "save" ? <LoaderCircle className="spin" size={17} /> : <Bookmark size={17} fill={saved ? "currentColor" : "none"} />}</button> : null}</header>
      <h3 className="opportunity-card-heading"><Link href={`/opportunities/${encodeURIComponent(opportunity.id)}`}>{opportunity.title}</Link></h3>
      <p className="opportunity-org">{opportunity.organization}</p>
      {!compact ? <p className="opportunity-description">{opportunity.description}</p> : null}
      <div className="opportunity-meta">{compact || opportunity.location !== opportunity.mode ? <span><MapPin size={13} aria-hidden="true" /> {opportunity.location}</span> : null}<span>{!compact && opportunity.mode === "Remote" ? <Globe2 size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />} {opportunity.mode}</span><span><CalendarDays size={13} aria-hidden="true" /> {opportunity.deadline}</span></div>
      {!compact && opportunity.budget ? <p className="opportunity-budget"><span>Budget</span><strong>{opportunity.budget}</strong></p> : null}
      {!compact && opportunity.skills.length ? <div className="person-card-tags opportunity-skills" aria-label="Relevant skills">{opportunity.skills.map((skill) => <Tag key={skill}>{skill}</Tag>)}</div> : null}
      {!compact && !opportunity.owner && opportunity.reasons?.length ? <div className="opportunity-relevance"><Sparkles size={15} aria-hidden="true" /><div><strong>Why this could fit</strong><p>{opportunity.reasons[0]}</p></div></div> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      <footer className="opportunity-card-actions">{opportunity.owner ? <Link className="button button-secondary" href={`/opportunities/${encodeURIComponent(opportunity.id)}`}>Manage listing</Link> : <><Button type="button" variant={applied ? "secondary" : "primary"} onClick={() => setApplicationOpen(true)} disabled={applied || opportunity.expired || (opportunity.status !== undefined && opportunity.status !== "OPEN")}>{applied ? <><Check size={15} /> Applied</> : opportunity.expired || (opportunity.status !== undefined && opportunity.status !== "OPEN") ? "Applications closed" : <>Apply <ArrowRight size={15} /></>}</Button><Link className="button button-secondary" href={`/opportunities/${encodeURIComponent(opportunity.id)}`}>View details</Link></>}</footer>
      {applicationOpen ? <OpportunityApplicationDialog opportunity={opportunity} onClose={() => setApplicationOpen(false)} onApplied={() => { setApplied(true); setApplicationOpen(false); }} /> : null}
    </article>
  );
}

export function CircleCard({ circle, presentation = "default", onMembershipChange }: { circle: CircleSummary; presentation?: "default" | "compact"; onMembershipChange?: (status: string) => void }) {
  const [membershipStatus, setMembershipStatus] = useState(circle.joined ? "ACTIVE" : circle.membershipStatus === "LEFT" ? "NONE" : circle.membershipStatus ?? "NONE");
  const [memberCount, setMemberCount] = useState(circle.members);
  const [joining, setJoining] = useState(false);
  const joiningRef = useRef(false);
  const [error, setError] = useState("");

  async function join() {
    if (membershipStatus !== "NONE" || joiningRef.current) return;
    joiningRef.current = true;
    setJoining(true);
    setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/circles/${encodeURIComponent(circle.id)}/join`, { method: "POST", body: JSON.stringify({}) });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      const member = root && typeof root.member === "object" && root.member !== null ? root.member as Record<string, unknown> : null;
      const status = member?.status;
      if (status !== "ACTIVE" && status !== "PENDING") throw new Error("Unconfirmed Circle membership.");
      setMembershipStatus(status);
      if (status === "ACTIVE") setMemberCount((current) => current + 1);
      onMembershipChange?.(status);
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Could not join this Circle.");
    } finally {
      joiningRef.current = false;
      setJoining(false);
    }
  }

  if (presentation === "compact") {
    const href = `/circles/${encodeURIComponent(circle.id)}`;
    const hasInvitation = membershipStatus === "PENDING" && circle.invited;
    const inviteOnly = circle.visibility === "INVITE_ONLY";
    const showMemberCount = !circle.visibility || circle.visibility === "PUBLIC" || membershipStatus === "ACTIVE";
    const visibilityLabel = circle.visibility === "PUBLIC" ? "Public" : circle.visibility === "PRIVATE" ? "Private" : inviteOnly ? "Invite only" : undefined;

    return (
      <article className={`circle-card ${circleStyles.card}`} data-presentation="compact" aria-label={circle.name}>
        <div className={circleStyles.identity}>
          <span className={circleStyles.symbol} aria-hidden="true"><UsersRound size={23} /></span>
          <div><h3 aria-label={circle.name}><Link href={href} aria-label={`Open ${circle.name}`}>{circle.name}</Link></h3>{circle.category ? <span className={circleStyles.category}>{circle.category}</span> : null}</div>
        </div>
        <p className={circleStyles.description}>{circle.description}</p>
        {circle.tags.length ? <div className={circleStyles.tags} aria-label="Circle topics">{circle.tags.slice(0, 2).map((tag) => <span key={tag}>{tag}</span>)}</div> : null}
        <div className={circleStyles.meta}>
          {showMemberCount ? <span><UsersRound size={13} aria-hidden="true" />{memberCount.toLocaleString("en-US")} {memberCount === 1 ? "member" : "members"}</span> : null}
          {visibilityLabel ? <span>{visibilityLabel}</span> : null}
        </div>
        {error ? <p className={circleStyles.error} role="alert">{error}</p> : null}
        <footer className={circleStyles.footer}>
          {hasInvitation ? <Link className={`button button-secondary ${circleStyles.join}`} href={href}>Review invitation</Link> : <Button type="button" variant="secondary" className={circleStyles.join} onClick={join} disabled={joining || membershipStatus !== "NONE" || inviteOnly}>{joining ? <><LoaderCircle className="spin" size={14} aria-hidden="true" /> Joining…</> : membershipStatus === "ACTIVE" ? <><Check size={14} aria-hidden="true" /> Joined</> : membershipStatus === "PENDING" ? "Request pending" : membershipStatus !== "NONE" ? "Unavailable" : inviteOnly ? "Invite only" : circle.visibility === "PRIVATE" ? "Request to join" : "Join Circle"}</Button>}
          <Link className={circleStyles.detail} href={href} aria-label={`View ${circle.name}`}>View Circle<ChevronRight size={14} aria-hidden="true" /></Link>
        </footer>
      </article>
    );
  }

  return (
    <article className="circle-card">
      <div className={`circle-symbol circle-symbol-${circle.accent}`}><UsersRound size={22} /><i /><i /><i /></div>
      <Tag>{circle.tags[0] ?? "Community"}</Tag>
      <h3>{circle.name}</h3><p>{circle.description}</p>
      <div className="circle-tags">{circle.tags.slice(1).map((tag) => <span key={tag}>#{tag.replaceAll(" ", "").toLowerCase()}</span>)}</div>
      <div className="circle-stats"><span><strong>{memberCount.toLocaleString()}</strong> members</span>{circle.activeToday > 0 ? <span><i /> {circle.activeToday} active today</span> : null}</div>
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      <footer><Button type="button" variant={membershipStatus === "NONE" ? "primary" : "secondary"} onClick={join} disabled={joining || membershipStatus !== "NONE"}>{joining ? <><LoaderCircle className="spin" size={15} /> Joining…</> : membershipStatus === "ACTIVE" ? <><Check size={15} /> Joined</> : membershipStatus === "PENDING" ? <>Request pending</> : <>Join Circle <ArrowRight size={15} /></>}</Button><Link className="card-action-icon" href={`/circles/${circle.id}`} aria-label={`View ${circle.name}`}><ChevronRight size={16} /></Link></footer>
    </article>
  );
}

export { EventCard } from "./event-card";
