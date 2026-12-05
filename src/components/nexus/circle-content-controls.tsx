"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bookmark, Copy, MoreHorizontal, ThumbsUp } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import styles from "./circle-post-list.module.css";

export type CirclePermissions = { canEdit?: boolean; canDelete?: boolean; canModerate?: boolean; canComment?: boolean; canReact?: boolean; canSave?: boolean; canResolve?: boolean; canReport?: boolean };
export type CircleReaction = { count: number; active: boolean };
export function contentRecord(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null; }
export function parseReaction(value: unknown): CircleReaction {
  const result = contentRecord(value);
  if (!result || typeof result.count !== "number" || !Number.isInteger(result.count) || result.count < 0 || typeof result.active !== "boolean") throw new Error("Unconfirmed helpful reaction.");
  return { count: result.count, active: result.active };
}
function denied(error: unknown) { return error instanceof NexusApiError && [401, 403, 404].includes(error.status); }

export function HelpfulButton({ endpoint, reaction, allowed, onChange, onDenied }: { endpoint: string; reaction: CircleReaction; allowed: boolean; onChange: (value: CircleReaction) => void; onDenied: () => void }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), [endpoint]);
  async function toggle() {
    if (!allowed || request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try { const result = await apiRequest<unknown>(`${endpoint}/reaction`, { method: "PUT", body: JSON.stringify({ active: !reaction.active }), signal: controller.signal }); const next = parseReaction(contentRecord(result)?.reaction); if (!controller.signal.aborted) onChange(next); }
    catch (value: unknown) { if (!controller.signal.aborted) { if (denied(value)) onDenied(); setError(value instanceof NexusApiError ? value.message : "Helpful reaction could not be saved."); } }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  return <span className={styles.inlineAction}><button type="button" aria-label="Helpful" aria-pressed={reaction.active} disabled={!allowed || busy} onClick={() => void toggle()}><ThumbsUp size={14} aria-hidden="true" />Helpful <span>{reaction.count}</span></button>{error ? <span role="alert" className={styles.error}>{error}</span> : null}</span>;
}

export function SavePostButton({ postId, saved, allowed, onChange, onDenied }: { postId: string; saved: boolean; allowed: boolean; onChange: (saved: boolean) => void; onDenied: () => void }) {
  const request = useRef<AbortController | null>(null); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), [postId]);
  async function toggle() {
    if (!allowed || request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try { const payload = contentRecord(await apiRequest<unknown>(`/api/circle-posts/${encodeURIComponent(postId)}/save`, { method: "PUT", body: JSON.stringify({ saved: !saved }), signal: controller.signal })); if (typeof payload?.saved !== "boolean") throw new Error("Unconfirmed saved post"); if (!controller.signal.aborted) onChange(payload.saved); }
    catch (value: unknown) { if (!controller.signal.aborted) { if (denied(value)) onDenied(); setError(value instanceof NexusApiError ? value.message : "Post could not be saved."); } }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  return <span className={styles.inlineAction}><button type="button" aria-label={saved ? "Saved post" : "Save post"} aria-pressed={saved} disabled={!allowed || busy} onClick={() => void toggle()}><Bookmark size={14} fill={saved ? "currentColor" : "none"} aria-hidden="true" />{saved ? "Saved" : "Save"}</button>{error ? <span className={styles.error} role="alert">{error}</span> : null}</span>;
}

export function ContentMenu({ kind, id, title, body, viewer, post, onChanged, onDeleted, onDenied }: {
  kind: "post" | "comment"; id: string; title?: string | null; body: string; viewer?: CirclePermissions;
  post?: { circleId?: string; isPinned?: boolean; isLocked?: boolean; isResolved?: boolean; type: string };
  onChanged: (value: unknown) => void; onDeleted: () => void; onDenied: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null); const request = useRef<AbortController | null>(null);
  const restoreMenuFocus = useRef(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null); const [draft, setDraft] = useState(body); const [draftTitle, setDraftTitle] = useState(title ?? "");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const endpoint = `/api/circle-${kind === "post" ? "posts" : "comments"}/${encodeURIComponent(id)}`;
  useEffect(() => () => request.current?.abort(), [endpoint]);
  useEffect(() => { if (!dialog && restoreMenuFocus.current) { restoreMenuFocus.current = false; queueMicrotask(() => menu.current?.querySelector("summary")?.focus()); } }, [dialog]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(""), 3500); return () => window.clearTimeout(timer); }, [notice]);
  function closeDialog() { restoreMenuFocus.current = true; setDialog(null); }
  function open(next: "edit" | "delete") { if (menu.current) menu.current.open = false; setDraft(body); setDraftTitle(title ?? ""); setError(""); setNotice(""); setDialog(next); }
  async function mutate(method: "PATCH" | "DELETE", data?: Record<string, unknown>) {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(""); setNotice("");
    try {
      const payload = contentRecord(await apiRequest<unknown>(endpoint, { method, ...(data ? { body: JSON.stringify(data) } : {}), signal: controller.signal }));
      if (controller.signal.aborted) return;
      if (method === "DELETE") {
        if (payload?.deleted !== true || payload.id !== id) throw new Error("Unconfirmed deletion");
        const article = menu.current?.closest(kind === "comment" ? "[data-comment-id]" : "[data-post-id]");
        const next = article?.nextElementSibling?.querySelector<HTMLElement>("summary,button,a")
          ?? (kind === "comment" ? article?.closest("[data-post-id]")?.querySelector<HTMLElement>('footer button[aria-expanded]') : null)
          ?? document.querySelector<HTMLElement>('.circle-detail-page [role="tab"][aria-selected="true"]');
        // Wait until React removes the dialog and its focus trap. A microtask
        // can still run before that commit and send focus back into the modal.
        setDialog(null); onDeleted(); window.setTimeout(() => { if (next?.isConnected) next.focus(); }, 0);
      }
      else { onChanged(payload?.[kind]); closeDialog(); setNotice(kind === "post" ? "Post updated." : "Comment updated."); }
      if (menu.current) menu.current.open = false;
    } catch (value: unknown) { if (!controller.signal.aborted) { if (denied(value)) onDenied(); setError(value instanceof NexusApiError ? value.message : "The change could not be confirmed. Your draft is still here."); } }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  function submit(event: FormEvent) { event.preventDefault(); if (!draft.trim() || draft.trim().length > (kind === "post" ? 8000 : 3000)) return; void mutate("PATCH", { body: draft.trim(), ...(kind === "post" ? { title: draftTitle.trim() } : {}) }); }
  async function copyLink() {
    try { const url = new URL(post?.circleId ? `/circles/${encodeURIComponent(post.circleId)}` : window.location.pathname, window.location.origin); url.searchParams.set("post", id); await navigator.clipboard.writeText(url.href); setNotice("Post link copied."); setError(""); }
    catch { setError("The link could not be copied. Check your browser clipboard permission."); }
    if (menu.current) menu.current.open = false;
  }
  return <div className={styles.contentTools}>
    <details ref={menu} className={styles.menu} onKeyDown={(event) => { if (event.key === "Escape" && menu.current) { menu.current.open = false; menu.current.querySelector("summary")?.focus(); } }}><summary aria-label={kind === "post" ? "Post actions" : "Comment actions"}><MoreHorizontal size={17} aria-hidden="true" /></summary><div className={styles.menuItems}>
      {viewer?.canEdit === true ? <button type="button" disabled={busy} onClick={() => open("edit")}>Edit {kind}</button> : null}
      {viewer?.canDelete === true ? <button type="button" disabled={busy} onClick={() => open("delete")}>Delete {kind}</button> : null}
      {post && viewer?.canModerate === true ? <><button type="button" disabled={busy} onClick={() => void mutate("PATCH", { isPinned: !post.isPinned })}>{post.isPinned ? "Unpin post" : "Pin post"}</button><button type="button" disabled={busy} onClick={() => void mutate("PATCH", { isLocked: !post.isLocked })}>{post.isLocked ? "Unlock discussion" : "Lock discussion"}</button></> : null}
      {post?.type === "QUESTION" && viewer?.canResolve === true ? <button type="button" disabled={busy} onClick={() => void mutate("PATCH", { isResolved: !post.isResolved })}>{post.isResolved ? "Reopen question" : "Mark resolved"}</button> : null}
      {kind === "post" ? <button type="button" onClick={() => void copyLink()}><Copy size={13} aria-hidden="true" />Copy post link</button> : null}
      {viewer?.canReport !== false ? <Link href={`/report?${kind === "post" ? "circlePost" : "circleComment"}=${encodeURIComponent(id)}`}>Report {kind}</Link> : null}
    </div></details>
    {!dialog && error ? <p className={styles.error} role="alert">{error}</p> : null}{notice ? <span className={styles.toolNotice} role="status">{notice}</span> : null}
    {dialog ? <ResourceDialog title={dialog === "edit" ? `Edit ${kind}` : `Delete ${kind}?`} description={dialog === "edit" ? "Keep the useful context and correct what needs changing." : kind === "comment" ? "This removes this comment. Existing replies remain in the discussion." : "This removes the post and its discussion. This cannot be undone."} busy={busy} onClose={closeDialog}>
      {dialog === "edit" ? <form className={`resource-form ${styles.editForm}`} onSubmit={submit}>{kind === "post" ? <label><span>Title (optional)</span><input value={draftTitle} maxLength={180} disabled={busy} onChange={(event) => setDraftTitle(event.target.value)} /></label> : null}<label><span>{kind === "post" ? "Post text" : "Comment text"}</span><textarea value={draft} maxLength={kind === "post" ? 8000 : 3000} rows={5} required disabled={busy} onChange={(event) => setDraft(event.target.value)} /></label>{error ? <p role="alert" className={styles.error}>{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={closeDialog}>Cancel</Button><Button type="submit" disabled={busy || !draft.trim()}>{busy ? "Saving…" : "Save changes"}</Button></footer></form> : <div className={`resource-form ${styles.editForm}`}>{error ? <p role="alert" className={styles.error}>{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={closeDialog}>Cancel</Button><Button type="button" variant="danger" disabled={busy} onClick={() => void mutate("DELETE")}>{busy ? "Deleting…" : `Confirm delete ${kind}`}</Button></footer></div>}
    </ResourceDialog> : null}
  </div>;
}
