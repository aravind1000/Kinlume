"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, BookOpen, Check, Copy, Globe2, HandHeart, Languages, LoaderCircle, LockKeyhole, MapPin, Network, Pencil, ShieldCheck, Sparkles, Target, Wrench } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button, EmptyState, LoadingState } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import { NEXION_PROFILE_CHANGED_EVENT } from "./profile-events";
import { humanLabel, parseOwnProfile, visibilityLabel, type OwnProfile, type ProfileItem } from "./profile-data";
import styles from "./profile-experience.module.css";

type FocusDraft = { headline: string; bio: string; currentFocus: string; currentBuilding: string };
const focusDraft = (profile: OwnProfile): FocusDraft => ({ headline: profile.profile.headline, bio: profile.profile.bio, currentFocus: profile.profile.currentFocus, currentBuilding: profile.profile.currentBuilding });

function ReadableText({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const lines = value.split(/\r\n|\r|\n/);
  const long = value.length > 320 || lines.length > 4;
  const preview = lines.slice(0, 4).join("\n").slice(0, 320).trimEnd();
  return <><p id={textId} className={styles.bodyText}>{long && !expanded ? `${preview}…` : value}</p>{long ? <button type="button" className={styles.textButton} aria-controls={textId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Read more"}</button> : null}</>;
}

function ProfileSection({ title, id, icon: Icon, items, empty }: { title: string; id: string; icon: typeof Target; items: ProfileItem[]; empty: string }) {
  const [expanded, setExpanded] = useState(false);
  return <section id={`profile-${id}`} className={styles.section} aria-label={title}>
    <header><h2><Icon size={17} />{title}<span>{items.length}</span></h2>{id !== "projects" ? <Link href={`/profile/edit#${id}`} aria-label={`Edit ${title.toLowerCase()}`} className={styles.iconLink}><Pencil size={15} /></Link> : null}</header>
    {items.length ? <ul className={styles.rows}>{(expanded ? items : items.slice(0, 4)).map((item, index) => <li key={item.id ?? `${item.name}-${index}`}>
      <div className={styles.rowTitle}><h3>{item.name}</h3>{item.proficiency ? <span>{humanLabel(item.proficiency)}</span> : item.status ? <span>{humanLabel(item.status)}</span> : null}</div>
      {item.description ? <ReadableText value={item.description} /> : null}
      {item.visibility ? <small className={styles.visibility}><LockKeyhole size={11} />{visibilityLabel(item.visibility)}</small> : null}
    </li>)}</ul> : <div className={styles.empty}><p>{empty}</p>{id !== "projects" ? <Link href={`/profile/edit#${id}`}>Add {title.toLowerCase()} <ArrowRight size={13} /></Link> : null}</div>}
    {items.length > 4 ? <button className={styles.showAll} type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? `Show fewer ${title.toLowerCase()}` : `Show all ${items.length} ${title.toLowerCase()}`}</button> : null}
  </section>;
}

export function ProfileExperience() {
  const searchParams = useSearchParams();
  const [profile, setProfile] = useState<OwnProfile | null>(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState(() => searchParams.get("edit") === "focus");
  const [draft, setDraft] = useState<FocusDraft>({ headline: "", bio: "", currentFocus: "", currentBuilding: "" });
  const [saving, setSaving] = useState(false); const [saveError, setSaveError] = useState(""); const [status, setStatus] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyUnavailable, setCopyUnavailable] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const saveRequest = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const copyOperation = useRef(0);
  const committing = useRef(false);
  const editingRef = useRef(editing);
  const refreshPending = useRef(false);
  useEffect(() => { editingRef.current = editing; }, [editing]);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<unknown>("/api/me", { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      const parsed = parseOwnProfile(payload);
      if (!parsed) throw new Error("Invalid profile response");
      setProfile(parsed); setDraft(focusDraft(parsed)); setError("");
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) { generation.current += 1; setProfile(null); setError(failure instanceof NexusApiError ? failure.message : "Your profile could not be loaded. Please try again."); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    const changed = () => {
      if (committing.current || saveRequest.current) return;
      if (editingRef.current) { refreshPending.current = true; return; }
      setLoading(true); setRefresh((value) => value + 1);
    };
    window.addEventListener(NEXION_PROFILE_CHANGED_EVENT, changed);
    return () => { window.removeEventListener(NEXION_PROFILE_CHANGED_EVENT, changed); saveRequest.current?.abort(); generation.current += 1; };
  }, []);

  function openFocus() { if (profile) setDraft(focusDraft(profile)); setSaveError(""); setEditing(true); }
  function closeFocus() { if (!saveRequest.current) { setEditing(false); setSaveError(""); if (refreshPending.current) { refreshPending.current = false; setLoading(true); setRefresh((value) => value + 1); } } }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!profile || saveRequest.current) return;
    const controller = new AbortController(); saveRequest.current = controller;
    setSaving(true); setSaveError("");
    try {
      const payload = await apiRequest<unknown>("/api/me", { method: "PATCH", body: JSON.stringify(draft), signal: controller.signal });
      if (controller.signal.aborted) return;
      const parsed = parseOwnProfile(payload);
      if (!parsed || parsed.id !== profile.id) throw new Error("Invalid profile response");
      setProfile(parsed); setDraft(focusDraft(parsed)); setEditing(false); setStatus("Profile focus updated.");
      refreshPending.current = false;
      committing.current = true;
      window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT));
      committing.current = false;
    } catch (failure: unknown) {
      if (controller.signal.aborted) return;
      const message = failure instanceof NexusApiError ? failure.message : "Your changes could not be confirmed. Please retry or reload your profile.";
      if (failure instanceof NexusApiError && [401, 403, 404].includes(failure.status)) { generation.current += 1; setProfile(null); setEditing(false); setError(message); }
      else setSaveError(message);
    } finally { if (saveRequest.current === controller) { saveRequest.current = null; if (!controller.signal.aborted) setSaving(false); } }
  }
  async function copyProfile() {
    if (!profile) return;
    const activeGeneration = generation.current; const operation = ++copyOperation.current;
    const current = () => generation.current === activeGeneration && operation === copyOperation.current;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(new URL(`/profile/${encodeURIComponent(profile.id)}`, window.location.origin).href);
      if (current()) { setCopied(true); setCopyUnavailable(false); setStatus("Profile link copied. Members still need permission to view your fields."); }
    } catch { if (current()) { setCopyUnavailable(true); setStatus("Copy is unavailable in this browser. Open your profile link to copy it from the address bar."); } }
  }
  if (loading) return <div className={`profile-page ${styles.page}`}><h1 className={styles.pageTitle}>Your profile</h1><div className={styles.section}><LoadingState label="Loading your profile…" /></div></div>;
  if (!profile) return <div className={`profile-page ${styles.page}`}><h1 className={styles.pageTitle}>Your profile</h1><div className={styles.section}><EmptyState title="Your profile is unavailable." description={error} action={<Button onClick={() => { setLoading(true); setError(""); setRefresh((value) => value + 1); }}>Try again</Button>} /></div></div>;
  const details = profile.profile;
  const reputation = profile.reputation.filter((item) => item.signalCount > 0);
  const name = `${details.firstName} ${details.lastName}`.trim();
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
  const focus = [["Focused on", "currentFocus", details.currentFocus], ["Building", "currentBuilding", details.currentBuilding], ["Learning", "currentLearning", details.currentLearning], ["Exploring", "currentExploring", details.currentExploring]] as const;
  const fieldPrivacy = (key: string) => profile.profilePrivacy.find((item) => item.field === key)?.visibility ?? profile.preference?.defaultProfileVisibility;
  const missing = [!details.headline && { label: "Write your headline", anchor: "details" }, !details.bio && { label: "Tell your story", anchor: "about" }, !details.currentFocus && { label: "Share your current focus", anchor: "focus" }, !profile.skills.length && { label: "Add your skills", anchor: "skills" }, !profile.goals.length && { label: "Add a goal", anchor: "goals" }].filter((item): item is { label: string; anchor: string } => Boolean(item));
  return <div className={`profile-page ${styles.page}`}>
    <section className={`profile-hero ${styles.hero}`} aria-label="Your profile overview"><div className={styles.cover} aria-hidden="true"><span /><span /><span /></div><div className={styles.identity}>
      <Avatar name={name} initials={initials} src={failedAvatar === details.avatarUrl ? undefined : details.avatarUrl || undefined} size="xl" loading="eager" onPhotoError={() => setFailedAvatar(details.avatarUrl)} />
      <div className={styles.identityText}><span className={styles.ownerLabel}>Your profile</span><h1>{name}</h1><p>{details.headline || "Add a headline to help the right people find you."}</p><div className={styles.metadata}>{details.city || details.country ? <span><MapPin size={13} />{[details.city, details.country].filter(Boolean).join(", ")}</span> : null}{details.languages.length ? <span><Languages size={13} />{details.languages.join(", ")}</span> : null}</div></div>
      <div className={styles.actions}><Link href="/profile/edit" className={styles.primaryButton}><Pencil size={14} />Edit profile</Link><button type="button" className={styles.secondaryButton} onClick={() => void copyProfile()}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? "Link copied" : "Copy profile link"}</button></div>
    </div><div className={styles.ownerNote}><LockKeyhole size={13} /><span>You see all your saved fields here. Other members only see what your privacy settings allow.</span><Link href="/settings?tab=privacy#privacy">Manage privacy <ArrowRight size={12} /></Link></div></section>
    <nav className={styles.navigation} aria-label="Profile sections" data-horizontal-scroll><a href="#profile-about">About</a><a href="#profile-focus">Focus</a><a href="#profile-skills">Skills</a><a href="#profile-goals">Goals</a><a href="#profile-projects">Projects</a><a href="#profile-journeys">Journeys</a></nav>
    <p className={status ? styles.status : "sr-only"} role="status">{status}{copyUnavailable ? <> <Link href={`/profile/${encodeURIComponent(profile.id)}`}>Open profile link</Link></> : null}</p>
    <div className={styles.layout}><div className={styles.main}>
      <section id="profile-about" className={styles.section} aria-label="About"><header><h2>About</h2><Link className={styles.iconLink} href="/profile/edit#about" aria-label="Edit about"><Pencil size={15} /></Link></header>{details.bio ? <div className={styles.sectionBody}><ReadableText value={details.bio} /><span className={styles.visibility}><LockKeyhole size={11} />{visibilityLabel(fieldPrivacy("bio"))}</span></div> : <div className={styles.empty}><p>A short introduction helps people understand what you bring and what matters to you.</p><Link href="/profile/edit#about">Add an introduction <ArrowRight size={13} /></Link></div>}</section>
      <section id="profile-focus" className={styles.section} aria-label="Current focus"><header><h2><Sparkles size={17} />Current focus</h2><button type="button" className={styles.iconLink} aria-label="Edit focus" onClick={openFocus}><Pencil size={15} /></button></header><dl className={styles.focusGrid}>{focus.filter(([, , value]) => value).map(([label, key, value]) => <div key={key}><dt>{label}<span>{visibilityLabel(fieldPrivacy(key))}</span></dt><dd><ReadableText value={value} /></dd></div>)}</dl>{!focus.some(([, , value]) => value) ? <div className={styles.empty}><p>Share what you are building, learning or exploring right now.</p><button className={styles.textButton} type="button" onClick={openFocus}>Add your focus <ArrowRight size={13} /></button></div> : null}</section>
      <ProfileSection title="Skills" id="skills" icon={Wrench} items={profile.skills} empty="Add the skills you can bring to a meaningful collaboration." />
      <ProfileSection title="Goals" id="goals" icon={Target} items={profile.goals} empty="Tell the network what you want to make happen." />
      <div className={styles.pair}><ProfileSection title="Can help with" id="offers" icon={HandHeart} items={profile.offers} empty="Share one specific way you can help someone." /><ProfileSection title="Looking for" id="needs" icon={Target} items={profile.needs} empty="Name the help, expertise or collaborators you need." /></div>
      <ProfileSection title="Interests" id="interests" icon={Sparkles} items={profile.interests} empty="Find common ground through the topics you care about." />
      <ProfileSection title="Projects" id="projects" icon={Network} items={profile.projects} empty="No projects are linked to your profile yet. You can share ongoing work through a Journey." />
      <section id="profile-journeys" className={styles.section} aria-label="Journeys"><header><h2><BookOpen size={17} />Journeys</h2><Link href="/journeys" className={styles.textButton}>Manage journeys <ArrowRight size={13} /></Link></header>{profile.journeys.length ? <ul className={styles.journeys}>{profile.journeys.slice(0, 4).map((journey) => <li key={journey.id}><Link href={`/journeys/${encodeURIComponent(journey.id)}`}><span><strong>{journey.title}</strong>{journey.type || journey.status ? <small>{[journey.type, journey.status].filter((item): item is string => Boolean(item)).map(humanLabel).join(" · ")}</small> : null}</span><ArrowRight size={15} /></Link></li>)}</ul> : <div className={styles.empty}><p>Share the progress behind a goal, project or learning path.</p><Link href="/journeys">Start a Journey <ArrowRight size={13} /></Link></div>}</section>
    </div><aside className={styles.aside} aria-label="Profile tools">
      <section className={styles.section}><header><h2><ShieldCheck size={17} />Reputation</h2></header><div className={styles.sectionBody}><p className={styles.asideIntro}>Built through useful interactions, not followers.</p>{reputation.length ? <ul className={styles.reputation}>{reputation.map((item) => <li key={item.category}><div><span>{humanLabel(item.category)}</span><strong>{Math.round(item.score)}<small>/100</small></strong></div><progress max={100} value={item.score} aria-label={`${humanLabel(item.category)} reputation`} /><small>{item.signalCount} recorded signal{item.signalCount === 1 ? "" : "s"}</small></li>)}</ul> : <p className={styles.muted}>No reputation signals yet. They appear after useful connections and contributions.</p>}</div></section>
      <section className={styles.section}><header><h2><Globe2 size={17} />Your visibility</h2></header><div className={styles.sectionBody}><p className={styles.visibilityState}>{profile.discoverable === undefined || profile.discoveryMode === undefined ? "Review your discovery settings" : profile.discoverable && profile.discoveryMode === "VISIBLE" ? "Discovery is on" : "You are hidden from discovery"}</p><p className={styles.muted}>Field-level visibility still controls what people can read.</p><Link className={styles.textButton} href="/settings?tab=discovery#discovery">Review settings <ArrowRight size={13} /></Link></div></section>
      {missing.length ? <section className={styles.section}><header><h2>Make your profile useful</h2></header><ul className={styles.checklist}>{missing.map((item) => <li key={item.anchor + item.label}><Link href={`/profile/edit#${item.anchor}`}>{item.label}<ArrowRight size={13} /></Link></li>)}</ul></section> : null}
    </aside></div>
    {editing ? <ResourceDialog title="Edit profile focus" description="Keep your introduction and current focus specific. Existing privacy settings stay unchanged." onClose={closeFocus} busy={saving}><form className={styles.focusForm} onSubmit={save} aria-busy={saving}><label>Headline<input autoFocus maxLength={160} value={draft.headline} disabled={saving} onChange={(event) => setDraft((value) => ({ ...value, headline: event.target.value }))} /></label><label>Current focus<textarea rows={2} maxLength={500} value={draft.currentFocus} disabled={saving} onChange={(event) => setDraft((value) => ({ ...value, currentFocus: event.target.value }))} /></label><label>Currently building<textarea rows={2} maxLength={500} value={draft.currentBuilding} disabled={saving} onChange={(event) => setDraft((value) => ({ ...value, currentBuilding: event.target.value }))} /></label><label>Bio<textarea rows={3} maxLength={2000} value={draft.bio} disabled={saving} onChange={(event) => setDraft((value) => ({ ...value, bio: event.target.value }))} /></label>{saveError ? <p role="alert" className="form-notice error">{saveError}</p> : null}<footer><Button type="button" variant="secondary" disabled={saving} onClick={closeFocus}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? <LoaderCircle size={14} className={styles.spin} /> : <Check size={14} />}Save changes</Button></footer></form></ResourceDialog> : null}
  </div>;
}
