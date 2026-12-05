"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { CornerDownRight, Flag, Pencil, Send, ThumbsUp, Trash2 } from "lucide-react";
import type { SignalComment } from "@/domain/feed";
import { apiRequest } from "./api-client";
import { Button } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import { commentReceiptSchema, deletionReceiptSchema, signalCommentsSchema, validated } from "./feed-data";
import { FeedAvatar, FeedDate, FeedMenu, FeedText, feedDenied, feedError, memberName } from "./feed-ui";
import styles from "./feed.module.css";

function CommentItem({ comment, canComment, onChange, onDeleted, onCountChange, onDenied }: {
  comment: SignalComment; canComment: boolean; onChange: (value: SignalComment) => void; onDeleted: (id: string) => void; onCountChange: () => void; onDenied: () => void;
}) {
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [draft, setDraft] = useState(comment.sanitizedBody);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const endpoint = `/api/post-comments/${encodeURIComponent(comment.id)}`;
  useEffect(() => () => request.current?.abort(), []);
  async function mutate(method: "PATCH" | "DELETE" | "PUT", suffix = "", body?: object) {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
    try {
      const response = await apiRequest<unknown>(endpoint + suffix, { method, signal: controller.signal, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (controller.signal.aborted) return;
      if (method === "DELETE" && !suffix) { validated(deletionReceiptSchema, response); setDialog(null); onDeleted(comment.id); onCountChange(); }
      else { const updated = validated(commentReceiptSchema, response).comment; if (updated.id !== comment.id) throw new Error("Comment association mismatch"); onChange(updated); setDialog(null); }
    } catch (value) { if (!controller.signal.aborted) { setError(feedError(value)); if (feedDenied(value)) { onDeleted(comment.id); onDenied(); } } }
    finally { if (!controller.signal.aborted) setBusy(false); if (request.current === controller) request.current = null; }
  }
  function save(event: FormEvent) { event.preventDefault(); if (draft.trim()) void mutate("PATCH", "", { body: draft.trim() }); }
  return <article className={styles.comment} data-comment-id={comment.id}>
    <FeedAvatar author={comment.author} small />
    <div className={styles.commentMain}><div className={styles.commentBubble}><header><div><Link href={`/profile/${encodeURIComponent(comment.author.id)}`}>{memberName(comment.author)}</Link><FeedDate value={comment.createdAt} editedAt={comment.editedAt} /></div>
      <FeedMenu label="Comment actions">{(close) => <>
        {comment.viewer.canEdit ? <button role="menuitem" type="button" disabled={busy} onClick={() => { close(); setDraft(comment.sanitizedBody); setDialog("edit"); }}><Pencil size={15} />Edit comment</button> : null}
        {comment.viewer.canDelete ? <button role="menuitem" type="button" disabled={busy} onClick={() => { close(); setDialog("delete"); }}><Trash2 size={15} />Delete comment</button> : null}
        {comment.viewer.canReport ? <Link role="menuitem" href={`/report?postComment=${encodeURIComponent(comment.id)}`} onClick={close}><Flag size={15} />Report comment</Link> : null}
      </>}</FeedMenu></header><FeedText body={comment.sanitizedBody} compact /></div>
      <div className={styles.commentActions}><button type="button" aria-label="Like comment" aria-pressed={comment.reaction.active} disabled={busy || !comment.viewer.canReact} onClick={() => void mutate(comment.reaction.active ? "DELETE" : "PUT", "/reaction")}><ThumbsUp size={13} aria-hidden="true" />{comment.reaction.active ? "Liked" : "Like"}{comment.reaction.count ? <span>{comment.reaction.count}</span> : null}</button>
        {!comment.parentId ? <button type="button" aria-expanded={repliesOpen} onClick={() => setRepliesOpen(!repliesOpen)}><CornerDownRight size={13} aria-hidden="true" />{comment._count.replies ? `${comment._count.replies} ${comment._count.replies === 1 ? "reply" : "replies"}` : "Reply"}</button> : null}</div>
      {error && !dialog ? <p role="alert" className={styles.error}>{error}</p> : null}
      {repliesOpen && !comment.parentId ? <FeedComments postId={comment.postId} parentId={comment.id} canComment={canComment && comment.viewer.canComment} onCountChange={onCountChange} onDenied={onDenied} onReplyCountChange={(delta) => onChange({ ...comment, _count: { replies: Math.max(0, comment._count.replies + delta) } })} /> : null}
    </div>
    {dialog ? <ResourceDialog title={dialog === "edit" ? "Edit comment" : "Delete comment?"} description={dialog === "edit" ? "Keep the context useful and respectful." : "This removes your comment and its replies. This cannot be undone."} busy={busy} onClose={() => setDialog(null)}>
      <form className={`resource-form ${styles.composerForm}`} onSubmit={save}>{dialog === "edit" ? <label><span>Comment text</span><textarea rows={4} required maxLength={3000} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={busy} /></label> : null}{error ? <p role="alert" className={styles.error}>{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>{dialog === "edit" ? <Button type="submit" disabled={busy || !draft.trim()}>{busy ? "Saving…" : "Save comment"}</Button> : <Button type="button" variant="danger" disabled={busy} onClick={() => void mutate("DELETE")}>{busy ? "Deleting…" : "Confirm delete comment"}</Button>}</footer></form>
    </ResourceDialog> : null}
  </article>;
}

export function FeedComments({ postId, parentId, canComment, onCountChange, onDenied, onReplyCountChange }: {
  postId: string; parentId?: string; canComment: boolean; onCountChange: () => void; onDenied: () => void; onReplyCountChange?: (delta: number) => void;
}) {
  const [comments, setComments] = useState<SignalComment[]>([]); const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState("");
  const [body, setBody] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const readRequest = useRef<AbortController | null>(null); const writeRequest = useRef<AbortController | null>(null);
  const callbacks = useRef({ onCountChange, onDenied, onReplyCountChange });
  useEffect(() => { callbacks.current = { onCountChange, onDenied, onReplyCountChange }; }, [onCountChange, onDenied, onReplyCountChange]);
  const load = useCallback(async (next?: string) => {
    readRequest.current?.abort(); const controller = new AbortController(); readRequest.current = controller; setLoading(true); setLoadError("");
    try {
      const query = new URLSearchParams({ limit: "10", ...(parentId ? { parentId } : {}), ...(next ? { cursor: next } : {}) });
      const result = validated(signalCommentsSchema, await apiRequest<unknown>(`/api/posts/${encodeURIComponent(postId)}/comments?${query}`, { signal: controller.signal }));
      if (result.comments.some((comment) => comment.postId !== postId || comment.parentId !== (parentId ?? null))) throw new Error("Comment association mismatch");
      if (!controller.signal.aborted) { setComments((previous) => next ? [...previous, ...result.comments.filter((item) => !previous.some((old) => old.id === item.id))] : result.comments); setCursor(result.nextCursor); }
    } catch (value) { if (!controller.signal.aborted) { setLoadError(feedError(value, "Comments could not be loaded.")); if (feedDenied(value)) { setComments([]); setCursor(null); callbacks.current.onDenied(); } } }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [postId, parentId]);
  useEffect(() => { let subscribed = true; queueMicrotask(() => { if (subscribed) void load(); }); return () => { subscribed = false; readRequest.current?.abort(); writeRequest.current?.abort(); }; }, [load]);
  async function submit(event: FormEvent) {
    event.preventDefault(); if (writeRequest.current || loading || !canComment || !body.trim()) return;
    const controller = new AbortController(); writeRequest.current = controller; setBusy(true); setError("");
    try {
      const response = validated(commentReceiptSchema, await apiRequest<unknown>(`/api/posts/${encodeURIComponent(postId)}/comments`, { method: "POST", signal: controller.signal, body: JSON.stringify({ body: body.trim(), ...(parentId ? { parentId } : {}) }) }));
      if (response.comment.postId !== postId || response.comment.parentId !== (parentId ?? null)) throw new Error("Unconfirmed comment");
      if (!controller.signal.aborted) { setBody(""); setComments((old) => [response.comment, ...old.filter((item) => item.id !== response.comment.id)]); callbacks.current.onCountChange(); callbacks.current.onReplyCountChange?.(1); }
    } catch (value) { if (!controller.signal.aborted) { setError(feedError(value, "Your comment could not be confirmed. Your draft is still here.")); if (feedDenied(value)) callbacks.current.onDenied(); } }
    finally { if (!controller.signal.aborted) setBusy(false); if (writeRequest.current === controller) writeRequest.current = null; }
  }
  return <section className={parentId ? styles.replies : styles.comments} aria-label={parentId ? "Replies" : "Comments"}>
    {canComment ? <form className={styles.commentForm} onSubmit={submit}><label><span className="sr-only">{parentId ? "Write a reply" : "Write a comment"}</span><textarea rows={2} maxLength={3000} required value={body} disabled={busy} onChange={(event) => setBody(event.target.value)} placeholder={parentId ? "Add a thoughtful reply…" : "Add to the conversation…"} /></label><div><small>{body.length ? `${body.length}/3,000` : "A useful perspective can start a connection."}</small><button className={styles.primarySmall} type="submit" disabled={busy || loading || !body.trim()}>{busy ? "Sending…" : parentId ? "Reply" : "Comment"}<Send size={13} aria-hidden="true" /></button></div>{error ? <p role="alert" className={styles.error}>{error}</p> : null}</form> : !parentId ? <p className={styles.muted}>Comments are closed for this signal.</p> : null}
    {comments.map((comment) => <CommentItem key={comment.id} comment={comment} canComment={canComment} onChange={(value) => setComments((old) => old.map((item) => item.id === value.id ? value : item))} onDeleted={(id) => { setComments((old) => old.filter((item) => item.id !== id)); callbacks.current.onReplyCountChange?.(-1); }} onCountChange={onCountChange} onDenied={onDenied} />)}
    {loading ? <p role="status" className={styles.muted}>Loading {parentId ? "replies" : "comments"}…</p> : null}
    {loadError ? <div className={styles.inlineError}><p role="alert">{loadError}</p><button type="button" onClick={() => void load(cursor ?? undefined)}>Retry</button></div> : null}
    {!loading && !loadError && !comments.length ? <p className={styles.muted}>{parentId ? "No replies yet." : "Be the first to add something useful."}</p> : null}
    {!loading && !loadError && cursor ? <button className={styles.textButton} type="button" onClick={() => void load(cursor)}>Load more {parentId ? "replies" : "comments"}</button> : null}
  </section>;
}
