"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, BookOpen, Check, Clock3, Copy, Flag, FolderKanban, HandHeart, Languages, LoaderCircle, MapPin, MessageCircle, RefreshCw, Send, ShieldCheck, Sparkles, Target, UserPlus, Wrench } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { relationshipTypes, type RelationshipType } from "./types";
import { Avatar, Button, EmptyState, LoadingState } from "./ui";
import styles from "./public-profile.module.css";

type GraphItem = { name: string; description: string };
type Viewer = { isSelf: boolean; connectionStatus: "NONE" | "PENDING_SENT" | "PENDING_RECEIVED" | "CONNECTED" | "UNKNOWN"; requestId: string | null; conversationId: string | null; canRequest: boolean };
type VisibleProfile = {
  id: string; name: string; initials: string; avatarUrl?: string; headline: string; bio: string; location: string; languages: string[];
  focus: string; building: string; learning: string; exploring: string;
  goals: GraphItem[]; skills: GraphItem[]; needs: GraphItem[]; offers: GraphItem[]; interests: GraphItem[];
  projects: { id: string; title: string; description: string; role: string }[];
  reputation: { category: string; score: number; signalCount: number }[];
  journeys: { id: string; title: string; description: string }[]; viewer: Viewer;
};
const relationshipLabels: Record<RelationshipType, string> = { FRIENDSHIP: "Friendship", MENTORSHIP: "Mentorship", ENTREPRENEURSHIP: "Entrepreneurship", JOB: "Job", COLLABORATION: "Collaboration", LEARNING: "Learning", LOCAL_ACTIVITY: "Local activity", TRAVEL: "Travel", NETWORKING: "Networking" };
function record(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function text(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function rows(value: unknown): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !record(item))) throw new Error("Invalid profile collection.");
  return value as Record<string, unknown>[];
}
function graph(value: unknown, key: string): GraphItem[] {
  return rows(value).map((item) => { const nested = record(item[key]); if (!nested || !text(nested.name)) throw new Error("Invalid profile item."); return { name: text(nested.name), description: text(item.description) || text(nested.description) }; });
}
function photoUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
}
export function parseVisibleProfile(payload: unknown): VisibleProfile | null {
  const user = record(record(payload)?.user); const profile = record(user?.profile);
  if (!user || !profile || !text(user.id)) return null;
  try {
    const sharedNames = [text(profile.firstName), text(profile.lastName)].filter(Boolean); const name = sharedNames.join(" ") || "Kinlume member";
    const rawViewer = record(user.viewer); let viewer: Viewer = { isSelf: false, connectionStatus: "UNKNOWN", requestId: null, conversationId: null, canRequest: false };
    if (rawViewer) {
      if (typeof rawViewer.isSelf !== "boolean" || typeof rawViewer.canRequest !== "boolean" || typeof rawViewer.connectionStatus !== "string" || !["NONE", "PENDING_SENT", "PENDING_RECEIVED", "CONNECTED"].includes(rawViewer.connectionStatus)
        || !(rawViewer.requestId === null || text(rawViewer.requestId)) || !(rawViewer.conversationId === null || text(rawViewer.conversationId))) return null;
      viewer = { isSelf: rawViewer.isSelf, canRequest: rawViewer.canRequest, connectionStatus: rawViewer.connectionStatus as Viewer["connectionStatus"], requestId: text(rawViewer.requestId) || null, conversationId: text(rawViewer.conversationId) || null };
    }
    if (profile.languages !== undefined && (!Array.isArray(profile.languages) || profile.languages.some((value) => typeof value !== "string"))) return null;
    return {
      id: text(user.id), name, initials: name.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase(), avatarUrl: photoUrl(profile.avatarUrl),
      headline: text(profile.headline), bio: text(profile.bio), location: [text(profile.city), text(profile.country)].filter(Boolean).join(", "),
      languages: Array.isArray(profile.languages) ? profile.languages.map(text).filter(Boolean) : [], focus: text(profile.currentFocus), building: text(profile.currentBuilding), learning: text(profile.currentLearning), exploring: text(profile.currentExploring),
      goals: graph(user.goals, "goal"), skills: graph(user.skills, "skill"), needs: graph(user.needs, "need"), offers: graph(user.offers, "offer"), interests: graph(user.interests, "interest"),
      projects: rows(user.projects).map((item, index) => { const project = record(item.project); if (!project || !text(project.title)) throw new Error("Invalid project."); return { id: text(project.id) || `project-${index}`, title: text(project.title), description: text(project.description), role: text(item.role) }; }),
      reputation: rows(user.reputation).flatMap((item) => typeof item.category === "string" && typeof item.score === "number" && Number.isFinite(item.score) && item.score >= 0 && item.score <= 100 && typeof item.signalCount === "number" && Number.isInteger(item.signalCount) && item.signalCount > 0 ? [{ category: item.category, score: item.score, signalCount: item.signalCount }] : []),
      journeys: rows(user.journeys).map((item) => { if (!text(item.id) || !text(item.title)) throw new Error("Invalid Journey."); return { id: text(item.id), title: text(item.title), description: text(item.description) }; }), viewer,
    };
  } catch { return null; }
}
function failure(value: unknown, fallback: string) { return value instanceof NexusApiError ? value.message : fallback; }
function denied(value: unknown) { return value instanceof NexusApiError && [401, 403, 404].includes(value.status); }

function ExpandableText({ value, label }: { value: string; label: string }) {
  const id = useId(); const [expanded, setExpanded] = useState(false); const long = value.length > 280 || value.split("\n").length > 4;
  return <><p id={id} className={`${styles.text}${long && !expanded ? ` ${styles.clamped}` : ""}`}>{value}</p>{long ? <button type="button" className={styles.textButton} aria-label={`${expanded ? "Show less" : "Show more"} ${label}`} aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded((current) => !current)}>{expanded ? "Show less" : "Show more"}</button> : null}</>;
}
function Section({ title, icon: Icon, children }: { title: string; icon: typeof Target; children: ReactNode }) {
  const id = useId(); return <section className={styles.section} aria-labelledby={id}><header><Icon size={17} aria-hidden="true" /><h2 id={id}>{title}</h2></header>{children}</section>;
}
function ProfileList({ title, icon, items, compact = false }: { title: string; icon: typeof Target; items: GraphItem[]; compact?: boolean }) {
  const id = useId(); const [expanded, setExpanded] = useState(false); const limit = compact ? 8 : 4; const visible = expanded ? items : items.slice(0, limit);
  const empty = title === "Can help with" ? "No offers shared with you." : title === "Looking for" ? "No needs shared with you." : `No ${title.toLowerCase()} shared with you.`;
  return <Section title={title} icon={icon}>{items.length ? <><ul id={id} className={compact ? styles.tags : styles.items}>{visible.map((item, index) => <li key={`${item.name}-${index}`}>{compact ? item.name : <><strong>{item.name}</strong>{item.description ? <ExpandableText value={item.description} label={item.name} /> : null}</>}</li>)}</ul>{items.length > limit ? <button type="button" className={styles.textButton} aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded((current) => !current)}>{expanded ? `Show fewer ${title.toLowerCase()}` : `Show all ${items.length} ${title.toLowerCase()}`}</button> : null}</> : <p className={styles.empty}>{empty}</p>}</Section>;
}

export function PublicProfile({ userId }: { userId: string }) { return <MemberProfile key={userId} userId={userId} />; }
function MemberProfile({ userId }: { userId: string }) {
  const [profile, setProfile] = useState<VisibleProfile | null>(null); const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState(""); const [error, setError] = useState("");
  const [connectOpen, setConnectOpen] = useState(false); const [reason, setReason] = useState(""); const [message, setMessage] = useState(""); const [relationshipType, setRelationshipType] = useState<RelationshipType>("COLLABORATION");
  const [sending, setSending] = useState(false); const [copying, setCopying] = useState(false); const [notice, setNotice] = useState(""); const [shareUrl, setShareUrl] = useState(""); const [refresh, setRefresh] = useState(0); const [failedAvatar, setFailedAvatar] = useState<string>();
  const [allProjects, setAllProjects] = useState(false); const [allJourneys, setAllJourneys] = useState(false);
  const readRequest = useRef<AbortController | null>(null); const mutation = useRef<AbortController | null>(null); const copyRequest = useRef<AbortController | null>(null); const heading = useRef<HTMLHeadingElement>(null);
  const clearAccess = useCallback((value: unknown) => {
    if (!denied(value)) return false;
    readRequest.current?.abort(); readRequest.current = null; mutation.current?.abort(); mutation.current = null; copyRequest.current?.abort(); copyRequest.current = null;
    setProfile(null); setLoadError(failure(value, "This profile is no longer available.")); setLoading(false); setSending(false); setCopying(false); setConnectOpen(false); setReason(""); setMessage(""); setNotice(""); setShareUrl(""); setError(""); return true;
  }, []);
  useEffect(() => () => { readRequest.current?.abort(); mutation.current?.abort(); copyRequest.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController(); readRequest.current = controller;
    apiRequest<unknown>(`/api/profile/${encodeURIComponent(userId)}`, { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted || readRequest.current !== controller) return;
      const parsed = parseVisibleProfile(payload); if (!parsed || parsed.id !== userId) throw new Error("Invalid profile response.");
      setProfile(parsed); setLoadError(""); setFailedAvatar(undefined); setLoading(false);
    }).catch((value: unknown) => { if (!controller.signal.aborted && readRequest.current === controller && !clearAccess(value)) { setLoadError(failure(value, "This profile could not be loaded. Please retry.")); setLoading(false); } });
    return () => { controller.abort(); if (readRequest.current === controller) readRequest.current = null; };
  }, [userId, refresh, clearAccess]);
  function reload() { readRequest.current?.abort(); setLoading(true); setLoadError(""); setRefresh((current) => current + 1); }
  function closeConnect() { if (mutation.current) return; setConnectOpen(false); setError(""); }
  async function connect(event: FormEvent) {
    event.preventDefault(); if (!profile || !profile.viewer.canRequest || profile.viewer.connectionStatus !== "NONE" || profile.viewer.isSelf || mutation.current) return;
    if (reason.trim().length < 10 || reason.trim().length > 500 || message.trim().length > 1000) { setError("Use 10–500 characters for your reason and no more than 1,000 for the optional message."); return; }
    const controller = new AbortController(); mutation.current = controller; setSending(true); setError(""); setNotice("");
    try {
      const request = record(record(await apiRequest<unknown>("/api/connections", { method: "POST", body: JSON.stringify({ receiverId: profile.id, relationshipType, reason: reason.trim(), message: message.trim() || undefined }), signal: controller.signal }))?.request);
      if (!request || !text(request.id) || request.receiverId !== userId || request.status !== "PENDING" || !text(request.senderId) || request.senderId === userId || request.relationshipType !== relationshipType) throw new Error("Unconfirmed connection request.");
      if (controller.signal.aborted || mutation.current !== controller) return;
      setProfile((current) => current ? { ...current, viewer: { ...current.viewer, connectionStatus: "PENDING_SENT", requestId: text(request.id), canRequest: false } } : current);
      setConnectOpen(false); setReason(""); setMessage(""); setNotice("Connection request sent. A conversation opens only if they accept."); reload();
      window.setTimeout(() => heading.current?.focus(), 0);
    } catch (value: unknown) {
      if (controller.signal.aborted || mutation.current !== controller || clearAccess(value)) return;
      setError(failure(value, "The request could not be confirmed. Your draft is still here; please retry."));
      if (value instanceof NexusApiError && value.status === 409) { setConnectOpen(false); reload(); window.setTimeout(() => heading.current?.focus(), 0); }
    } finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setSending(false); } }
  }
  async function copyProfile() {
    if (!profile || copyRequest.current) return; const controller = new AbortController(); copyRequest.current = controller; setCopying(true); setNotice(""); setShareUrl("");
    const url = new URL(`/profile/${encodeURIComponent(profile.id)}`, window.location.origin).href;
    try { if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable"); await navigator.clipboard.writeText(url); if (!controller.signal.aborted) setNotice("Profile link copied. Their visibility settings still apply."); }
    catch { if (!controller.signal.aborted) { setShareUrl(url); setNotice("Copy the profile link below. Their visibility settings still apply."); } }
    finally { if (copyRequest.current === controller) { copyRequest.current = null; if (!controller.signal.aborted) setCopying(false); } }
  }
  if (loading && !profile) return <div className={`public-profile-page ${styles.page}`}><LoadingState label="Loading profile…" /></div>;
  if (!profile) return <div className={`public-profile-page ${styles.page}`}><EmptyState title="This profile isn’t available." description={loadError || "This profile may be private or no longer available to you."} action={<div className={styles.actions}><Button onClick={reload}>Retry profile</Button><Link href="/discover" className="button button-secondary">Return to discovery</Link></div>} /></div>;
  const viewer = profile.viewer; const focus: [string, string][] = [["Focused on", profile.focus], ["Building", profile.building], ["Learning", profile.learning], ["Exploring", profile.exploring]];
  const visibleFocus = focus.filter(([, value]) => value);
  return <div className={`public-profile-page ${styles.page}`}>
    <div className={styles.topline}><Link href="/discover"><ArrowLeft size={14} aria-hidden="true" />Back to discovery</Link><button type="button" disabled={loading || sending} onClick={reload}><RefreshCw size={14} aria-hidden="true" />{loading ? "Refreshing…" : "Refresh profile"}</button></div>
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}{error && !connectOpen ? <p className={styles.error} role="alert">{error}</p> : null}
    {loadError ? <div className={styles.error} role="alert"><span>{loadError} The details below may be out of date.</span><Button variant="quiet" onClick={reload}>Retry profile</Button></div> : null}
    {shareUrl ? <label className={styles.share}><span>Profile link</span><input readOnly aria-label="Profile link" value={shareUrl} onFocus={(event) => event.target.select()} /></label> : null}
    <section className={`public-profile-hero ${styles.hero}`} aria-labelledby="member-profile-name">
      <div className={styles.identity}><Avatar initials={profile.initials} name={profile.name} src={failedAvatar === profile.avatarUrl ? undefined : profile.avatarUrl} size="xl" accent="blue" onPhotoError={() => setFailedAvatar(profile.avatarUrl)} /><div className={styles.identityText}><h1 id="member-profile-name" ref={heading} tabIndex={-1}>{profile.name}</h1><p>{profile.headline || "Headline not shared"}</p><div className={styles.metadata}>{profile.location ? <span><MapPin size={14} aria-hidden="true" />{profile.location}</span> : null}{profile.languages.length ? <span><Languages size={14} aria-hidden="true" />{profile.languages.join(", ")}</span> : null}</div></div></div>
      <div className={styles.actions}>
        {viewer.isSelf ? <Link href="/profile" className="button button-primary">View your profile</Link> : viewer.connectionStatus === "CONNECTED" ? <>{viewer.conversationId ? <Link href={`/messages?conversation=${encodeURIComponent(viewer.conversationId)}`} className="button button-primary"><MessageCircle size={15} aria-hidden="true" />Message</Link> : <Link href="/connections" className="button button-primary">View connections</Link>}<span className={styles.connectionState}><Check size={14} aria-hidden="true" />Connected</span></> : viewer.connectionStatus === "PENDING_SENT" ? <><Button variant="secondary" disabled><Clock3 size={14} aria-hidden="true" />Request sent</Button><Link href="/connections" className={styles.textLink}>View requests</Link></> : viewer.connectionStatus === "PENDING_RECEIVED" ? <Link href="/connections" className="button button-primary"><UserPlus size={15} aria-hidden="true" />Review request</Link> : viewer.connectionStatus === "NONE" && viewer.canRequest ? <Button disabled={loading || sending} onClick={() => { setError(""); setConnectOpen(true); }}><UserPlus size={15} aria-hidden="true" />Connect with context</Button> : viewer.connectionStatus === "UNKNOWN" ? <Link href="/connections" className="button button-secondary">View connections</Link> : <span className={styles.connectionState}>Connection requests are not available</span>}
        <Button variant="secondary" disabled={copying} onClick={() => void copyProfile()}><Copy size={14} aria-hidden="true" />Copy profile link</Button>{!viewer.isSelf ? <Link href={`/report?user=${encodeURIComponent(profile.id)}`} className="button button-quiet"><Flag size={14} aria-hidden="true" />Report</Link> : null}
      </div>
    </section>
    <div className={styles.layout}><div className={styles.main}>
      <Section title="About" icon={BookOpen}>{profile.bio ? <ExpandableText value={profile.bio} label="about" /> : <p className={styles.empty}>No introduction shared with you yet.</p>}</Section>
      <Section title="Current focus" icon={Sparkles}>{visibleFocus.length ? <dl className={styles.focus}>{visibleFocus.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><ExpandableText value={value} label={label.toLowerCase()} /></dd></div>)}</dl> : <p className={styles.empty}>No current focus shared with you.</p>}</Section>
      <ProfileList title="Goals" icon={Target} items={profile.goals} />
      {profile.projects.length ? <Section title="Projects" icon={FolderKanban}><div className={styles.entries}>{(allProjects ? profile.projects : profile.projects.slice(0, 3)).map((project) => <article key={project.id}><h3>{project.title}</h3>{project.role ? <span className={styles.role}>{project.role}</span> : null}{project.description ? <ExpandableText value={project.description} label={project.title} /> : null}</article>)}</div>{profile.projects.length > 3 ? <button type="button" className={styles.textButton} aria-expanded={allProjects} onClick={() => setAllProjects((current) => !current)}>{allProjects ? "Show fewer projects" : `Show all ${profile.projects.length} projects`}</button> : null}</Section> : null}
      {profile.journeys.length ? <Section title="Journeys" icon={BookOpen}><div className={styles.entries}>{(allJourneys ? profile.journeys : profile.journeys.slice(0, 3)).map((journey) => <article key={journey.id}><h3><Link href={`/journeys/${encodeURIComponent(journey.id)}`}>{journey.title}<ArrowRight size={14} aria-hidden="true" /></Link></h3>{journey.description ? <ExpandableText value={journey.description} label={journey.title} /> : null}</article>)}</div>{profile.journeys.length > 3 ? <button type="button" className={styles.textButton} aria-expanded={allJourneys} onClick={() => setAllJourneys((current) => !current)}>{allJourneys ? "Show fewer journeys" : `Show all ${profile.journeys.length} journeys`}</button> : null}</Section> : null}
    </div><aside className={styles.side} aria-label="Skills and collaboration">
      <ProfileList title="Skills" icon={Wrench} items={profile.skills} compact />
      <ProfileList title="Can help with" icon={HandHeart} items={profile.offers} />
      <ProfileList title="Looking for" icon={Target} items={profile.needs} />
      <ProfileList title="Interests" icon={Sparkles} items={profile.interests} compact />
      {profile.reputation.length ? <Section title="Reputation" icon={ShieldCheck}><p className={styles.hint}>Category scores from recorded activity, not verified qualifications.</p><dl className={styles.reputation}>{profile.reputation.map((item) => <div key={item.category}><dt>{item.category.replaceAll("_", " ").toLowerCase()}</dt><dd>{Math.round(item.score)}<span>/100</span></dd></div>)}</dl></Section> : null}
      <p className={styles.privacy}><ShieldCheck size={15} aria-hidden="true" />Only details this member has shared with you are shown.</p>
    </aside></div>
    {connectOpen ? <ResourceDialog title={`Connect with ${profile.name}`} description="Explain what you have in common and how you could help each other. They choose whether to accept." busy={sending} onClose={closeConnect}><form className={`resource-form ${styles.form}`} onSubmit={connect}><label><span>Relationship type</span><select value={relationshipType} disabled={sending} onChange={(event) => setRelationshipType(event.target.value as RelationshipType)}>{relationshipTypes.map((type) => <option key={type} value={type}>{relationshipLabels[type]}</option>)}</select></label><label><span>Why would you like to meet?</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={10} maxLength={500} rows={3} required disabled={sending} placeholder="Share specific context or something you could help each other with." /></label><label><span>Optional message</span><textarea value={message} onChange={(event) => setMessage(event.target.value)} maxLength={1000} rows={2} disabled={sending} /></label>{error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={sending} onClick={closeConnect}>Cancel</Button><Button type="submit" disabled={sending || reason.trim().length < 10}>{sending ? <><LoaderCircle className={styles.spin} size={15} aria-hidden="true" />Sending…</> : <><Send size={15} aria-hidden="true" />Send request</>}</Button></footer></form></ResourceDialog> : null}
  </div>;
}
