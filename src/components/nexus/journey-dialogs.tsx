"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import { journeyTypes, parseJourneyProgress, readJourneyRecord, type JourneyProgress, type JourneySummary } from "./journey-data";
import styles from "./journey-dialogs.module.css";

const visibilityOptions = [["PUBLIC", "Public"], ["CONNECTIONS_ONLY", "Connections only"], ["MATCHING_ONLY", "Matching only"], ["PRIVATE", "Private"]] as const;
type AccessDenied = { onAccessDenied?: (error: NexusApiError) => void };
type JourneyDialogProps = AccessDenied & { journey?: JourneySummary; onClose: () => void; onSaved: (id: string) => void };
type JourneyProgressDialogProps = AccessDenied & { journey: JourneySummary; post?: JourneyProgress; onClose: () => void; onSaved: () => void };
function isDenied(value: unknown): value is NexusApiError { return value instanceof NexusApiError && [401, 403, 404].includes(value.status); }

export function JourneyDialog(props: JourneyDialogProps) { return <JourneyForm key={props.journey?.id ?? "new"} {...props} />; }
function JourneyForm({ journey, onClose, onSaved, onAccessDenied }: JourneyDialogProps) {
  const hintId = useId(); const request = useRef<AbortController | null>(null);
  const [title, setTitle] = useState(journey?.title ?? ""); const [description, setDescription] = useState(journey?.description ?? "");
  const [type, setType] = useState(journey?.type ?? "PROJECT"); const [visibility, setVisibility] = useState(journey?.visibility ?? "PUBLIC");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try {
      if (title.trim().length < 3 || title.trim().length > 160) throw new Error("Use a title between 3 and 160 characters.");
      if (description.trim().length < 10 || description.trim().length > 3000) throw new Error("Add a description between 10 and 3,000 characters.");
      const result = readJourneyRecord(await apiRequest<unknown>(journey ? `/api/journeys/${encodeURIComponent(journey.id)}` : "/api/journeys", { method: journey ? "PATCH" : "POST", body: JSON.stringify({ title: title.trim(), description: description.trim(), type, visibility }), signal: controller.signal }));
      const saved = readJourneyRecord(result?.journey);
      if (!saved || typeof saved.id !== "string" || !saved.id || typeof saved.title !== "string" || (journey && saved.id !== journey.id)) throw new Error("The Journey could not be confirmed. Your draft is still here.");
      if (!controller.signal.aborted) onSaved(saved.id);
    } catch (value: unknown) { if (!controller.signal.aborted) { if (isDenied(value) && onAccessDenied) onAccessDenied(value); else setError(value instanceof Error ? value.message : "Your Journey could not be saved."); } }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  return <ResourceDialog title={journey ? "Edit Journey" : "Start a Journey"} description={journey ? "Update your focus and choose who can see your progress. Existing updates stay attached." : "Give people context about what you are building, learning, or working toward."} busy={busy} onClose={onClose}>
    <form className={`resource-form ${styles.form}`} onSubmit={submit}>
      <label><span>Journey title</span><input value={title} onChange={(event) => setTitle(event.target.value)} minLength={3} maxLength={160} required disabled={busy} placeholder="What are you working toward?" /></label>
      <label><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} minLength={10} maxLength={3000} rows={4} required disabled={busy} placeholder="Your goal, your starting point, and why it matters." /></label>
      <div className={styles.fields}><label><span>Journey type</span><select value={type} onChange={(event) => setType(event.target.value)} disabled={busy}>{journeyTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label><span>Visibility</span><select value={visibility} onChange={(event) => setVisibility(event.target.value)} aria-describedby={hintId} disabled={busy}>{visibilityOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
      <p id={hintId} className={styles.hint}>{visibility === "PUBLIC" ? "Members permitted to view your content can read and follow this Journey." : visibility === "CONNECTIONS_ONLY" ? "Only you and your accepted connections can read this Journey." : visibility === "MATCHING_ONLY" ? "This Journey is not published in the public directory. Matching-only visibility does not make its updates public." : "Only you can read this Journey and its progress updates."}</p>
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      <footer><Button type="button" variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : journey ? "Save Journey" : "Create Journey"}</Button></footer>
    </form>
  </ResourceDialog>;
}

export function JourneyProgressDialog(props: JourneyProgressDialogProps) { return <ProgressForm key={`${props.journey.id}:${props.post?.id ?? "new"}`} {...props} />; }
function ProgressForm({ journey, post, onClose, onSaved, onAccessDenied }: JourneyProgressDialogProps) {
  const hintId = useId(); const request = useRef<AbortController | null>(null);
  const [body, setBody] = useState(post?.body ?? ""); const [progress, setProgress] = useState(post?.progress !== undefined && post.progress !== null ? String(post.progress) : "");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try {
      if (!body.trim() || body.trim().length > 5000) throw new Error("Write an update between 1 and 5,000 characters.");
      const percentage = progress.trim() ? Number(progress) : null;
      if (percentage !== null && (!Number.isInteger(percentage) || percentage < 0 || percentage > 100)) throw new Error("Progress must be a whole number between 0 and 100.");
      if (!post && (journey.status !== "ACTIVE" || journey.completedAt)) throw new Error("Reopen this Journey before posting a new update.");
      const endpoint = `/api/journeys/${encodeURIComponent(journey.id)}/posts${post ? `/${encodeURIComponent(post.id)}` : ""}`;
      const result = readJourneyRecord(await apiRequest<unknown>(endpoint, { method: post ? "PATCH" : "POST", body: JSON.stringify({ body: body.trim(), ...(percentage !== null ? { progress: percentage } : post ? { progress: null } : {}) }), signal: controller.signal }));
      const raw = readJourneyRecord(result?.post); const saved = parseJourneyProgress(raw);
      if (!saved || raw?.journeyId !== journey.id || (post && saved.id !== post.id)) throw new Error("The progress update could not be confirmed. Your draft is still here.");
      if (!controller.signal.aborted) onSaved();
    } catch (value: unknown) { if (!controller.signal.aborted) { if (isDenied(value) && onAccessDenied) onAccessDenied(value); else setError(value instanceof Error ? value.message : "Your progress update could not be saved."); } }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  return <ResourceDialog title={post ? "Edit progress" : "Share progress"} description={journey.title} busy={busy} onClose={onClose}>
    <form className={`resource-form ${styles.form}`} onSubmit={submit}>
      <label><span>Progress update</span><textarea value={body} onChange={(event) => setBody(event.target.value)} rows={5} maxLength={5000} required disabled={busy} placeholder="What changed? What did you learn? What comes next?" /></label>
      <div className={styles.counter}>{body.length}/5000</div>
      <label><span>Progress percentage (optional)</span><input aria-describedby={hintId} type="number" min={0} max={100} step={1} value={progress} onChange={(event) => setProgress(event.target.value)} disabled={busy} placeholder="0–100" /></label>
      <p id={hintId} className={styles.hint}>Add your own estimate, or leave it blank. A percentage is optional and does not automatically complete the Journey.</p>
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      <footer><Button type="button" variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !body.trim()}>{busy ? "Saving…" : post ? "Save update" : "Publish update"}</Button></footer>
    </form>
  </ResourceDialog>;
}
