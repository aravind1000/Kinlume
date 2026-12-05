"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpen, Check, CheckCircle2, Clock3, ExternalLink, Globe2, LockKeyhole, Pencil, Plus, RotateCcw, Share2, Trash2, UserPlus } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button, EmptyState, LoadingState } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import { JourneyDialog, JourneyProgressDialog } from "./journey-dialogs";
import { adaptJourney, journeyDate, journeyTypeLabel, journeyTypes, journeyVisibilityLabel, parseJourneyProgress, readJourneyRecord, type JourneyProgress, type JourneySummary } from "./journey-data";
import styles from "./journey-detail.module.css";

function errorMessage(value: unknown, fallback: string) { return value instanceof NexusApiError ? value.message : fallback; }
function denied(value: unknown) { return value instanceof NexusApiError && [401, 403, 404].includes(value.status); }
function validDate(value: unknown) { return typeof value === "string" && Number.isFinite(Date.parse(value)); }
function validCursor(value: unknown) { return value === null || (typeof value === "string" && value.length > 0); }
function parseHistory(payload: unknown, journeyId: string): { posts: JourneyProgress[]; nextCursor: string | null } {
  const root = readJourneyRecord(payload);
  if (!root || !Array.isArray(root.posts) || !validCursor(root.nextCursor)) throw new Error("Invalid progress history.");
  const posts = root.posts.map((value) => { const raw = readJourneyRecord(value); const post = parseJourneyProgress(value); if (!post || raw?.journeyId !== journeyId) throw new Error("Invalid progress update."); return post; });
  if (new Set(posts.map((post) => post.id)).size !== posts.length) throw new Error("Invalid progress history.");
  return { posts, nextCursor: root.nextCursor as string | null };
}
function parseDetail(payload: unknown, journeyId: string): JourneySummary {
  const raw = readJourneyRecord(readJourneyRecord(payload)?.journey); const next = adaptJourney(raw); const counts = readJourneyRecord(raw?._count);
  if (!raw || !next || next.id !== journeyId || typeof raw.isOwner !== "boolean" || typeof raw.description !== "string" || !next.title.trim()
    || !journeyTypes.some(([type]) => type === raw.type) || !["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"].includes(String(raw.status))
    || !["PUBLIC", "CONNECTIONS_ONLY", "MATCHING_ONLY", "PRIVATE"].includes(String(raw.visibility))
    || !validDate(raw.startedAt) || !validDate(raw.updatedAt) || !(raw.completedAt === null || validDate(raw.completedAt))
    || !Array.isArray(raw.followers) || raw.followers.some((follower) => typeof readJourneyRecord(follower)?.userId !== "string")
    || ![counts?.posts, counts?.followers].every((count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0)) throw new Error("Invalid Journey details.");
  const page = parseHistory({ posts: raw.posts, nextCursor: raw.postsNextCursor }, journeyId);
  return { ...next, updates: page.posts, postsNextCursor: page.nextCursor };
}

function JourneyOwner({ journey }: { journey: JourneySummary }) {
  const [failedPhoto, setFailedPhoto] = useState<string | undefined>();
  const sharedName = journey.ownerName && journey.ownerName !== "Kinlume member";
  const content = <><Avatar name={journey.ownerName} initials={journey.ownerInitials} src={failedPhoto === journey.ownerAvatarUrl ? undefined : journey.ownerAvatarUrl} size="sm" accent="blue" onPhotoError={() => setFailedPhoto(journey.ownerAvatarUrl)} /><span><strong>{journey.ownerName}</strong><small>{journey.ownerHeadline || (journey.isOwner ? "Your Journey" : "Journey author")}</small></span>{sharedName ? <ExternalLink size={13} aria-hidden="true" /> : null}</>;
  return sharedName ? <Link className={styles.owner} href={`/profile/${encodeURIComponent(journey.ownerId)}`}>{content}</Link> : <div className={styles.owner}>{content}</div>;
}

function TimelinePost({ post, owner, disabled, onEdit, onDelete }: { post: JourneyProgress; owner: boolean; disabled: boolean; onEdit: () => void; onDelete: () => void }) {
  const bodyId = useId(); const [expanded, setExpanded] = useState(false);
  const long = post.body.length > 350 || post.body.split("\n").length > 5;
  const edited = post.updatedAt && new Date(post.updatedAt).getTime() > new Date(post.createdAt).getTime() + 1000;
  return <article className={`journey-progress-post ${styles.update}`} data-post-id={post.id}>
    <header><span className={styles.timelineDot} aria-hidden="true" /><time dateTime={post.createdAt}>{journeyDate(post.createdAt)}</time>{edited ? <small>Edited</small> : null}{typeof post.progress === "number" ? <span className={styles.percentage}>{post.progress}% reported</span> : null}</header>
    <p id={bodyId} className={`${styles.updateBody}${long && !expanded ? ` ${styles.clamped}` : ""}`}>{post.body}</p>
    {long ? <button type="button" className={styles.textButton} aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded((value) => !value)}>{expanded ? "Show less" : "Show more"}</button> : null}
    {typeof post.progress === "number" ? <progress className={styles.progress} max={100} value={post.progress} aria-label={`${post.progress}% reported progress`} /> : null}
    {owner ? <footer><button type="button" disabled={disabled} onClick={onEdit}><Pencil size={13} aria-hidden="true" />Edit progress</button><button type="button" disabled={disabled} onClick={onDelete}><Trash2 size={13} aria-hidden="true" />Delete progress</button></footer> : null}
  </article>;
}

export function JourneyDetail({ journeyId }: { journeyId: string }) { return <JourneyDetailContent key={journeyId} journeyId={journeyId} />; }
function JourneyDetailContent({ journeyId }: { journeyId: string }) {
  const [journey, setJourney] = useState<JourneySummary | null>(null); const [posts, setPosts] = useState<JourneyProgress[]>([]);
  const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null); const [loadingMore, setLoadingMore] = useState(false); const [moreError, setMoreError] = useState("");
  const [busy, setBusy] = useState(false); const [sharing, setSharing] = useState(false); const [shareUrl, setShareUrl] = useState("");
  const [editing, setEditing] = useState(false); const [progressDialog, setProgressDialog] = useState<JourneyProgress | "new" | null>(null); const [deleting, setDeleting] = useState<JourneyProgress | null>(null);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false); const [refresh, setRefresh] = useState(0);
  const mutation = useRef<AbortController | null>(null); const pagination = useRef<AbortController | null>(null); const shareTask = useRef<AbortController | null>(null); const revision = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null); const endpoint = `/api/journeys/${encodeURIComponent(journeyId)}`;
  const handleDenied = useCallback((value: unknown) => {
    if (!denied(value)) return false;
    revision.current += 1;
    mutation.current?.abort(); mutation.current = null; pagination.current?.abort(); pagination.current = null; shareTask.current?.abort(); shareTask.current = null;
    setJourney(null); setPosts([]); setNextCursor(null); setLoadError(errorMessage(value, "This Journey is unavailable."));
    setLoading(false); setLoadingMore(false); setBusy(false); setSharing(false); setError(""); setMoreError(""); setNotice(""); setShareUrl(""); setEditing(false); setProgressDialog(null); setDeleting(null);
    return true;
  }, []);
  useEffect(() => () => { mutation.current?.abort(); pagination.current?.abort(); shareTask.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController(); const version = ++revision.current;
    apiRequest<unknown>(endpoint, { signal: controller.signal }).then((payload) => {
      const next = parseDetail(payload, journeyId);
      if (controller.signal.aborted || version !== revision.current) return;
      setJourney(next); setPosts(next.updates); setNextCursor(next.postsNextCursor); setLoading(false); setLoadError("");
    }).catch((value: unknown) => {
      if (controller.signal.aborted || version !== revision.current) return;
      if (handleDenied(value)) return;
      setLoadError(errorMessage(value, "This Journey could not be loaded.")); setLoading(false);
    });
    return () => controller.abort();
  }, [endpoint, journeyId, refresh, handleDenied]);
  function invalidate() { revision.current += 1; pagination.current?.abort(); pagination.current = null; setLoadingMore(false); setMoreError(""); }
  function reload() { invalidate(); setLoading(true); setLoadError(""); setRefresh((value) => value + 1); }
  async function loadMore() {
    if (pagination.current || !nextCursor || loading || !journey) return;
    const controller = new AbortController(); pagination.current = controller; const version = revision.current;
    setLoadingMore(true); setMoreError("");
    try {
      const page = parseHistory(await apiRequest<unknown>(`${endpoint}/posts?limit=20&cursor=${encodeURIComponent(nextCursor)}`, { signal: controller.signal }), journeyId);
      if (controller.signal.aborted || version !== revision.current) return;
      setPosts((current) => [...new Map([...current, ...page.posts].map((post) => [post.id, post])).values()]); setNextCursor(page.nextCursor === nextCursor ? null : page.nextCursor);
    } catch (value: unknown) { if (!controller.signal.aborted && version === revision.current && !handleDenied(value)) setMoreError(errorMessage(value, "More updates could not be loaded. Please retry.")); }
    finally { if (pagination.current === controller) { pagination.current = null; if (!controller.signal.aborted) setLoadingMore(false); } }
  }
  async function toggleFollow() {
    if (!journey || journey.isOwner || mutation.current) return;
    const controller = new AbortController(); mutation.current = controller; setBusy(true); setError(""); setNotice(""); const following = !journey.following;
    try {
      const payload = readJourneyRecord(await apiRequest<unknown>(`${endpoint}/follow`, { method: following ? "POST" : "DELETE", signal: controller.signal }));
      if (following ? readJourneyRecord(payload?.follower)?.journeyId !== journeyId : payload?.following !== false) throw new Error("Unconfirmed follow update.");
      if (controller.signal.aborted) return;
      setJourney((current) => current ? { ...current, following } : current); setNotice(following ? "You are following this Journey." : "You are no longer following this Journey."); reload();
    } catch (value: unknown) { if (!controller.signal.aborted && !handleDenied(value)) setError(errorMessage(value, "Your follow preference could not be confirmed. Please retry.")); }
    finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function toggleCompletion() {
    if (!journey?.isOwner || mutation.current) return;
    const completed = journey.status === "ACTIVE" && !journey.completedAt; const controller = new AbortController(); mutation.current = controller; setBusy(true); setError(""); setNotice("");
    try {
      const next = parseDetail(await apiRequest<unknown>(endpoint, { method: "PATCH", body: JSON.stringify({ completed }), signal: controller.signal }), journeyId);
      if (next.status !== (completed ? "COMPLETED" : "ACTIVE")) throw new Error("Unconfirmed Journey status.");
      if (controller.signal.aborted) return;
      invalidate(); setJourney(next); setPosts(next.updates); setNextCursor(next.postsNextCursor); setLoading(false); setLoadError(""); setNotice(completed ? "Journey marked complete. Your updates remain available to permitted viewers." : "Journey reopened. You can share progress again.");
    } catch (value: unknown) { if (!controller.signal.aborted && !handleDenied(value)) setError(errorMessage(value, "The Journey status could not be confirmed. Please retry.")); }
    finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function deletePost() {
    if (!deleting || !journey?.isOwner || mutation.current) return;
    const postId = deleting.id; const controller = new AbortController(); mutation.current = controller; setBusy(true); setError("");
    try {
      const payload = readJourneyRecord(await apiRequest<unknown>(`${endpoint}/posts/${encodeURIComponent(postId)}`, { method: "DELETE", signal: controller.signal }));
      if (payload?.deleted !== true || payload.id !== postId) throw new Error("Unconfirmed update deletion.");
      if (controller.signal.aborted) return;
      setPosts((current) => current.filter((post) => post.id !== postId)); setJourney((current) => current ? { ...current, posts: Math.max(0, current.posts - 1) } : current); setDeleting(null); setNotice("Progress update deleted."); reload();
      window.setTimeout(() => heading.current?.focus(), 0);
    } catch (value: unknown) { if (!controller.signal.aborted && !handleDenied(value)) setError(errorMessage(value, "The update could not be deleted. Please retry.")); }
    finally { if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function shareJourney() {
    if (!journey || shareTask.current) return;
    const controller = new AbortController(); shareTask.current = controller; setSharing(true); setError(""); setNotice(""); setShareUrl(""); const url = new URL(`/journeys/${encodeURIComponent(journeyId)}`, window.location.origin).href;
    try {
      if (navigator.share) { try { await navigator.share({ title: journey.title, url }); return; } catch (value: unknown) { if (controller.signal.aborted || (value instanceof Error && value.name === "AbortError")) return; } }
      if (controller.signal.aborted) return;
      try { if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable"); await navigator.clipboard.writeText(url); if (!controller.signal.aborted) setNotice("Journey link copied. Its visibility settings still apply."); }
      catch { if (!controller.signal.aborted) { setShareUrl(url); setNotice("Copy the Journey link below. Its visibility settings still apply."); } }
    } finally { if (shareTask.current === controller) { shareTask.current = null; if (!controller.signal.aborted) setSharing(false); } }
  }

  if (!journey && loading) return <div className={`journey-detail-page ${styles.page}`}><LoadingState label="Loading Journey…" /></div>;
  if (!journey) return <div className={`journey-detail-page ${styles.page}`}><Link className={styles.back} href="/journeys"><ArrowLeft size={14} />All Journeys</Link><EmptyState title="Journey unavailable" description={loadError || "This Journey may be private or no longer available."} action={<Button onClick={reload}>Retry Journey</Button>} /></div>;
  const completed = journey.status === "COMPLETED" || Boolean(journey.completedAt); const active = journey.status === "ACTIVE" && !completed;
  const statusLabel = completed ? "Completed" : journey.status === "PAUSED" ? "Paused" : journey.status === "ARCHIVED" ? "Archived" : "In progress";
  const latestProgress = journey.latestPost?.progress; const longDescription = journey.description.length > 420 || journey.description.split("\n").length > 5;
  return <div className={`journey-detail-page ${styles.page}`}>
    <Link className={styles.back} href="/journeys"><ArrowLeft size={14} aria-hidden="true" />All Journeys</Link>
    {error && !deleting ? <p className={styles.error} role="alert">{error}</p> : null}{notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {loadError ? <div className={styles.error} role="alert"><span>{loadError} The details below may be out of date.</span><Button variant="quiet" onClick={reload}>Retry Journey</Button></div> : null}
    {shareUrl ? <label className={styles.share}><span>Journey link</span><input aria-label="Journey link" readOnly value={shareUrl} onFocus={(event) => event.target.select()} /></label> : null}
    <section className={`journey-detail-card ${styles.hero}`}><div className={styles.eyebrow}><BookOpen size={14} aria-hidden="true" /><span>{journeyTypeLabel(journey.type)}</span><span className={completed ? styles.completeBadge : styles.activeBadge}>{statusLabel}</span><span>{journey.visibility === "PUBLIC" ? <Globe2 size={12} aria-hidden="true" /> : <LockKeyhole size={12} aria-hidden="true" />}{journeyVisibilityLabel(journey.visibility)}</span></div><h1>{journey.title}</h1><JourneyOwner journey={journey} />
      <div className={styles.actions}>{journey.isOwner ? <>{active ? <Button disabled={busy} onClick={() => setProgressDialog("new")}><Plus size={14} aria-hidden="true" />Post progress</Button> : null}<Button variant="secondary" disabled={busy} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" />Edit Journey</Button><Button variant="quiet" disabled={busy} onClick={() => void toggleCompletion()}>{active ? <CheckCircle2 size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}{active ? "Mark complete" : "Reopen Journey"}</Button></> : <Button variant={journey.following ? "secondary" : "primary"} aria-pressed={journey.following} disabled={busy} onClick={() => void toggleFollow()}>{journey.following ? <Check size={14} aria-hidden="true" /> : <UserPlus size={14} aria-hidden="true" />}{journey.following ? "Unfollow Journey" : "Follow Journey"}</Button>}<Button variant="quiet" disabled={sharing} onClick={() => void shareJourney()}><Share2 size={14} aria-hidden="true" />Share Journey</Button></div>
      {!active && journey.isOwner ? <p className={styles.hint}>Your timeline is preserved. Reopen the Journey whenever you want to add a new update.</p> : null}
    </section>
    <div className={styles.layout}><section className={styles.timeline} aria-labelledby="journey-timeline"><div className={styles.sectionHeading}><div><h2 id="journey-timeline" ref={heading} tabIndex={-1}>Progress timeline</h2><p>{journey.posts} {journey.posts === 1 ? "update" : "updates"} · Newest first</p></div>{loading ? <span className={styles.hint}>Refreshing…</span> : null}</div>
      {posts.length ? <div className={styles.updates}>{posts.map((post) => <TimelinePost key={post.id} post={post} owner={journey.isOwner} disabled={busy} onEdit={() => setProgressDialog(post)} onDelete={() => { setError(""); setDeleting(post); }} />)}</div> : <div className={styles.empty}><BookOpen size={24} aria-hidden="true" /><h3>No progress updates yet</h3><p>{journey.isOwner ? "Share a first step, something you learned, or a challenge you are working through." : "The next step in this Journey will appear here when its author shares an update."}</p>{journey.isOwner && active ? <Button variant="secondary" disabled={busy} onClick={() => setProgressDialog("new")}>Post progress</Button> : null}</div>}
      {moreError ? <p className={styles.error} role="alert">{moreError}</p> : null}{nextCursor ? <Button className={styles.loadMore} variant="secondary" disabled={loadingMore || loading || busy} onClick={() => void loadMore()}>{loadingMore ? "Loading updates…" : "Load more updates"}</Button> : null}
    </section><aside className={styles.side} aria-label="Journey information"><section className={styles.surface}><h2>About this Journey</h2><p id="journey-description" className={`${styles.description}${longDescription && !descriptionExpanded ? ` ${styles.clamped}` : ""}`}>{journey.description}</p>{longDescription ? <button type="button" className={styles.textButton} aria-controls="journey-description" aria-expanded={descriptionExpanded} onClick={() => setDescriptionExpanded((value) => !value)}>{descriptionExpanded ? "Show less" : "Show more"}</button> : null}<dl className={styles.facts}><div><dt><Clock3 size={13} aria-hidden="true" />Started</dt><dd>{journeyDate(journey.startedAt)}</dd></div>{journey.completedAt ? <div><dt>Completed</dt><dd>{journeyDate(journey.completedAt)}</dd></div> : null}<div><dt>Following this Journey</dt><dd>{journey.followers} {journey.followers === 1 ? "person" : "people"}</dd></div><div><dt>Visibility</dt><dd>{journeyVisibilityLabel(journey.visibility)}</dd></div></dl></section>
      {typeof latestProgress === "number" ? <section className={styles.surface}><h2>Latest reported progress</h2><div className={styles.latestPercentage}><strong>{latestProgress}%</strong><span>Reported by the author</span></div><progress className={styles.progress} max={100} value={latestProgress} aria-label={`${latestProgress}% latest reported progress`} /><p className={styles.hint}>An optional estimate from the latest update, not an automated score.</p></section> : null}
    </aside></div>
    {editing ? <JourneyDialog journey={journey} onAccessDenied={handleDenied} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setNotice("Journey updated."); reload(); }} /> : null}
    {progressDialog ? <JourneyProgressDialog journey={journey} post={progressDialog === "new" ? undefined : progressDialog} onAccessDenied={handleDenied} onClose={() => setProgressDialog(null)} onSaved={() => { setProgressDialog(null); setNotice(progressDialog === "new" ? "Progress update published." : "Progress update saved."); reload(); }} /> : null}
    {deleting ? <ResourceDialog title="Delete progress update?" description="This removes this update from the Journey. This action cannot be undone." busy={busy} onClose={() => { setDeleting(null); setError(""); }}><div className={styles.deleteDialog}>{error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button variant="quiet" disabled={busy} onClick={() => { setDeleting(null); setError(""); }}>Keep update</Button><Button variant="danger" disabled={busy} onClick={() => void deletePost()}>{busy ? "Deleting…" : "Confirm delete"}</Button></footer></div></ResourceDialog> : null}
  </div>;
}
