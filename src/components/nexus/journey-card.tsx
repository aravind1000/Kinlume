"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Globe2, LoaderCircle, LockKeyhole, Plus, Users } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { journeyDate, journeyTypeLabel, journeyVisibilityLabel, readJourneyRecord, type JourneySummary } from "./journey-data";
import { Avatar, Button } from "./ui";
import styles from "./journey-card.module.css";

export function JourneyCard({ journey, onFollowChange, onPost, onUnavailable }: { journey: JourneySummary; onFollowChange: (following: boolean) => void; onPost: () => void; onUnavailable?: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const [failedPhoto, setFailedPhoto] = useState<string | undefined>(); const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const href = `/journeys/${encodeURIComponent(journey.id)}`;
  const completed = journey.status === "COMPLETED" || Boolean(journey.completedAt);
  const VisibilityIcon = journey.visibility === "PUBLIC" ? Globe2 : journey.visibility === "CONNECTIONS_ONLY" ? Users : LockKeyhole;
  async function toggleFollow() {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(""); const following = !journey.following;
    try {
      const raw = readJourneyRecord(await apiRequest<unknown>(`/api/journeys/${encodeURIComponent(journey.id)}/follow`, { method: following ? "POST" : "DELETE", signal: controller.signal }));
      if (controller.signal.aborted) return;
      const follower = readJourneyRecord(raw?.follower);
      if (following ? follower?.journeyId !== journey.id : raw?.following !== false) throw new Error("The change could not be confirmed. Refresh before trying again.");
      onFollowChange(following);
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) onUnavailable?.();
        else setError(cause instanceof Error ? cause.message : "Could not update your following preference.");
      }
    }
    finally { if (pending.current === controller) pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  return <article className={`journey-card ${styles.card}`} aria-label={journey.title}>
    <div className={styles.identity}><Avatar initials={journey.ownerInitials} name={journey.ownerName} size="sm" src={failedPhoto === journey.ownerAvatarUrl ? undefined : journey.ownerAvatarUrl} onPhotoError={() => setFailedPhoto(journey.ownerAvatarUrl)} /><div><strong>{journey.ownerName}{journey.isOwner ? <span> · You</span> : null}</strong><p>{journey.ownerHeadline || "Sharing their progress"}</p></div><span className={styles.visibility} title={journeyVisibilityLabel(journey.visibility)}><VisibilityIcon size={13} aria-hidden="true" /><span>{journeyVisibilityLabel(journey.visibility)}</span></span></div>
    <div className={styles.content}>
      <div className={styles.category}><span>{journeyTypeLabel(journey.type)}</span>{completed ? <span className={styles.completed}><Check size={12} aria-hidden="true" /> Completed</span> : journey.status !== "ACTIVE" ? <span>{journey.status.toLowerCase()}</span> : null}</div>
      <h3><Link href={href}>{journey.title}</Link></h3><p className={styles.description}>{journey.description}</p>
      {journey.latestPost ? <div className={styles.latest}><span>Latest update{journeyDate(journey.latestPost.createdAt) ? ` · ${journeyDate(journey.latestPost.createdAt)}` : ""}</span><p>{journey.latestPost.body}</p></div> : null}
      {journey.latestPost?.progress !== undefined ? <div className={styles.progress}><progress value={journey.latestPost.progress} max={100} aria-label={`${journey.title} progress`} /><span>{journey.latestPost.progress}%</span></div> : null}
    </div>
    <footer className={styles.footer}><span className={styles.counts}>{journey.posts} {journey.posts === 1 ? "update" : "updates"} · {journey.followers} {journey.followers === 1 ? "follower" : "followers"}</span><div className={styles.actions}>
      {journey.isOwner ? journey.status === "ACTIVE" && !completed ? <Button variant="secondary" size="sm" onClick={onPost}><Plus size={14} aria-hidden="true" /> Post update</Button> : null : <Button variant="secondary" size="sm" disabled={busy} aria-label={`${journey.following ? "Unfollow" : "Follow"} ${journey.title}`} aria-pressed={journey.following} onClick={() => void toggleFollow()}>{busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : journey.following ? <Check size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}{journey.following ? "Following" : "Follow"}</Button>}
      <Link className={styles.open} href={href}>View journey <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </div></footer>{error ? <p className={styles.error} role="alert">{error}</p> : null}
  </article>;
}
