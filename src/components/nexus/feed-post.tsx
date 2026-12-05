"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Bookmark, Check, CheckCircle2, Copy, Flag, Globe2, HandHeart, LockKeyhole, MessageCircle, Pencil, Repeat2, Share2, ShieldCheck, ThumbsUp, Trash2, UsersRound } from "lucide-react";
import type { SignalPost } from "@/domain/feed";
import { apiRequest } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import { deletionReceiptSchema, signalReceiptSchema, validated } from "./feed-data";
import { FeedAuthor, FeedDate, FeedLink, FeedMenu, FeedText, feedDenied, feedError, signalLabels } from "./feed-ui";
import { FeedComposer, SignalHelpDialog } from "./feed-composer";
import { FeedComments } from "./feed-comments";
import { FeedPhotos } from "./feed-photos";
import styles from "./feed.module.css";

const audienceNames = { PUBLIC: "Everyone on Kinlume", CONNECTIONS_ONLY: "Connections only", PRIVATE: "Only you" } as const;

export function FeedPostCard({ post, detail = false, onChange, onCreated, onDeleted }: {
  post: SignalPost; detail?: boolean; onChange: (value: SignalPost) => void; onCreated: (value: SignalPost) => void; onDeleted: (id: string) => void;
}) {
  const [commentsOpen, setCommentsOpen] = useState(detail);
  const [dialog, setDialog] = useState<"edit" | "delete" | "repost" | "help" | "link" | null>(null);
  const [repostText, setRepostText] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [link, setLink] = useState("");
  const request = useRef<AbortController | null>(null); const refreshRequest = useRef<AbortController | null>(null);
  const article = useRef<HTMLElement>(null);
  useEffect(() => () => { request.current?.abort(); refreshRequest.current?.abort(); }, []);
  const endpoint = `/api/posts/${encodeURIComponent(post.id)}`;
  async function mutate(method: "PATCH" | "DELETE" | "PUT" | "POST", suffix = "", body?: object) {
    if (request.current) return;
    refreshRequest.current?.abort();
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(""); setNotice("");
    try {
      const payload = await apiRequest<unknown>(endpoint + suffix, { method, signal: controller.signal, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (controller.signal.aborted) return;
      if (method === "DELETE" && !suffix) { validated(deletionReceiptSchema, payload); setDialog(null); onDeleted(post.id); }
      else {
        const result = validated(signalReceiptSchema, payload).post;
        if (suffix === "/repost") { onCreated(result); setNotice("Reposted to your network."); void refresh(); }
        else { if (result.id !== post.id) throw new Error("Signal association mismatch"); onChange(result); }
        setDialog(null);
      }
    } catch (value) { if (!controller.signal.aborted) { setError(feedError(value)); if (feedDenied(value)) { setDialog(null); onDeleted(post.id); } } }
    finally { if (!controller.signal.aborted) setBusy(false); if (request.current === controller) request.current = null; }
  }
  async function refresh() {
    refreshRequest.current?.abort(); const controller = new AbortController(); refreshRequest.current = controller;
    try { const value = validated(signalReceiptSchema, await apiRequest<unknown>(endpoint, { signal: controller.signal })).post; if (!controller.signal.aborted && value.id === post.id) onChange(value); }
    catch (value) { if (!controller.signal.aborted && feedDenied(value)) onDeleted(post.id); }
  }
  function shareUrl() { return new URL(`/feed/${encodeURIComponent(post.id)}`, window.location.origin).href; }
  async function copy() {
    setError(""); const url = shareUrl();
    try { await navigator.clipboard.writeText(url); setNotice("Post link copied. Its audience permissions still apply."); }
    catch { setLink(url); setDialog("link"); }
  }
  async function share() {
    const url = shareUrl();
    if (!navigator.share) { await copy(); return; }
    try { await navigator.share({ title: "A signal on Kinlume", url }); }
    catch (value) { if (!(value instanceof DOMException && value.name === "AbortError")) { setLink(url); setDialog("link"); } }
  }
  const original = post.original;
  const AudienceIcon = post.visibility === "PUBLIC" ? Globe2 : post.visibility === "PRIVATE" ? LockKeyhole : UsersRound;
  const helpVisible = !original && ["BUILDING", "QUESTION", "LOOKING_FOR", "OFFER"].includes(post.kind) && !post.isResolved;
  function repost(event: FormEvent) { event.preventDefault(); void mutate("POST", "/repost", { commentary: repostText.trim() }); }
  return <article ref={article} className={styles.post} data-post-id={post.id}>
    {original ? <div className={styles.repostLabel}><Repeat2 size={14} aria-hidden="true" />A signal worth passing on</div> : null}
    <header className={styles.postHeader}><FeedAuthor author={post.author}><div className={styles.postMeta}><Link href={`/feed/${encodeURIComponent(post.id)}`} aria-label="Open signal"><FeedDate value={post.createdAt} editedAt={post.editedAt} /></Link><span title={audienceNames[post.visibility]} aria-label={audienceNames[post.visibility]}><AudienceIcon size={12} aria-hidden="true" /></span></div></FeedAuthor>
      <FeedMenu>{(close) => <>
        <button type="button" role="menuitem" disabled={busy} onClick={() => { close(); void mutate(post.saved ? "DELETE" : "PUT", "/save"); }}><Bookmark size={15} />{post.saved ? "Remove bookmark" : "Save for later"}</button>
        {post.viewer.canEdit ? <><button type="button" role="menuitem" disabled={busy} onClick={() => { close(); setDialog("edit"); }}><Pencil size={15} />Edit post</button><button type="button" role="menuitem" disabled={busy} onClick={() => { close(); void mutate("PATCH", "", { commentsLocked: !post.commentsLocked }); }}><LockKeyhole size={15} />{post.commentsLocked ? "Open comments" : "Close comments"}</button>
          {helpVisible || post.isResolved ? <button type="button" role="menuitem" disabled={busy} onClick={() => { close(); void mutate("PATCH", "", { isResolved: !post.isResolved }); }}><CheckCircle2 size={15} />{post.isResolved ? "Reopen signal" : "Mark as resolved"}</button> : null}</> : null}
        <button type="button" role="menuitem" onClick={() => { close(); void copy(); }}><Copy size={15} />Copy link</button>
        {post.viewer.canReport ? <Link role="menuitem" href={`/report?post=${encodeURIComponent(post.id)}`} onClick={close}><Flag size={15} />Report post</Link> : null}
        {post.viewer.canDelete ? <button type="button" role="menuitem" className={styles.danger} disabled={busy} onClick={() => { close(); setDialog("delete"); }}><Trash2 size={15} />Delete post</button> : null}
      </>}</FeedMenu>
    </header>
    <div className={styles.postContent}><div className={styles.signalMeta}><span className={styles.kindBadge} data-kind={post.kind}>{signalLabels[post.kind].label}</span>{post.isResolved ? <span className={styles.resolved}><CheckCircle2 size={13} />Resolved</span> : null}{post.saved ? <span className={styles.savedLabel}><Bookmark size={12} />Saved</span> : null}</div>
      {post.sanitizedBody ? <FeedText body={post.sanitizedBody} /> : null}
      <FeedPhotos images={post.images} />
      <FeedLink value={post.linkUrl} />
      {post.topics.length ? <div className={styles.topics}>{post.topics.map((topic) => <span key={topic}>#{topic}</span>)}</div> : null}
      {original ? <div className={styles.original}><FeedAuthor author={original.author}><FeedDate value={original.createdAt} /></FeedAuthor><span className={styles.kindBadge} data-kind={original.kind}>{signalLabels[original.kind].label}</span><FeedText body={original.sanitizedBody} compact /><FeedPhotos images={original.images} /><FeedLink value={original.linkUrl} /><Link className={styles.textButton} href={`/feed/${encodeURIComponent(original.id)}`}>View original signal ↗</Link></div> : null}
      {helpVisible ? <div className={styles.helpStrip}><HandHeart size={18} aria-hidden="true" /><span>{post.kind === "OFFER" ? "A little help can go a long way." : "Could your experience move this forward?"}</span>{post.viewer.canHelp ? <button type="button" disabled={busy} onClick={() => setDialog("help")}>{post.kind === "OFFER" ? "I'm interested" : "I can help"}</button> : post.viewer.connectionStatus === "CONNECTED" ? <Link href={`/profile/${encodeURIComponent(post.author.id)}`}>Your connection ↗</Link> : post.viewer.connectionStatus.startsWith("PENDING") ? <Link href="/connections">Request pending</Link> : <Link href={`/profile/${encodeURIComponent(post.author.id)}`}>View profile</Link>}</div> : null}
    </div>
    <div className={styles.engagement}><span>{post.reaction.count ? <><ThumbsUp size={12} aria-hidden="true" />{post.reaction.count} {post.reaction.count === 1 ? "like" : "likes"}</> : "A conversation can start with you"}</span><div><button type="button" onClick={() => setCommentsOpen(!commentsOpen)}>{post._count.comments} {post._count.comments === 1 ? "comment" : "comments"}</button>{post._count.reposts > 0 ? <span>· {post._count.reposts} {post._count.reposts === 1 ? "repost" : "reposts"}</span> : null}</div></div>
    <footer className={styles.postActions}><button type="button" aria-label="Like post" aria-pressed={post.reaction.active} disabled={busy || !post.viewer.canReact} onClick={() => void mutate(post.reaction.active ? "DELETE" : "PUT", "/reaction")}><ThumbsUp size={17} fill={post.reaction.active ? "currentColor" : "none"} aria-hidden="true" /><span>{post.reaction.active ? "Liked" : "Like"}</span></button><button type="button" aria-expanded={commentsOpen} onClick={() => setCommentsOpen(!commentsOpen)}><MessageCircle size={17} aria-hidden="true" /><span>Comment</span></button>
      <FeedMenu label="Share post" trigger={<><Share2 size={17} aria-hidden="true" /><span>Share</span></>}>{(close) => <><button type="button" role="menuitem" onClick={() => { close(); void copy(); }}><Copy size={15} />Copy link</button><button type="button" role="menuitem" onClick={() => { close(); void share(); }}><Share2 size={15} />Share link…</button>{post.viewer.canRepost ? <button type="button" role="menuitem" disabled={busy} onClick={() => { close(); setRepostText(""); setDialog("repost"); }}><Repeat2 size={15} />Repost to your network</button> : null}</>}</FeedMenu>
      <button type="button" aria-label={post.saved ? "Unsave post" : "Save post"} aria-pressed={post.saved} disabled={busy} onClick={() => void mutate(post.saved ? "DELETE" : "PUT", "/save")}><Bookmark size={17} fill={post.saved ? "currentColor" : "none"} aria-hidden="true" /><span>{post.saved ? "Saved" : "Save"}</span></button>
    </footer>
    {notice ? <p className={styles.postNotice} role="status"><Check size={14} aria-hidden="true" />{notice}</p> : null}{error && !dialog ? <p className={styles.postError} role="alert">{error}</p> : null}
    {commentsOpen ? <FeedComments postId={post.id} canComment={post.viewer.canComment} onCountChange={() => void refresh()} onDenied={() => void refresh()} /> : null}
    {dialog === "edit" ? <FeedComposer post={post} author={post.author} onClose={() => setDialog(null)} onSaved={onChange} /> : null}
    {dialog === "help" ? <SignalHelpDialog post={post} onClose={() => setDialog(null)} onSent={() => { setDialog(null); setNotice("Connection request sent. They decide whether to accept."); void refresh(); }} /> : null}
    {dialog === "delete" ? <ResourceDialog title="Delete this post?" description="The post, its discussion and associated reposts will be removed. This cannot be undone." busy={busy} onClose={() => setDialog(null)}><div className={`resource-form ${styles.composerForm}`}>{error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button><Button type="button" variant="danger" disabled={busy} onClick={() => void mutate("DELETE")}>{busy ? "Deleting…" : "Confirm delete post"}</Button></footer></div></ResourceDialog> : null}
    {dialog === "repost" ? <ResourceDialog title="Pass the signal on" description="Share the original context, not a copied version. If the author restricts or removes it, the repost disappears too." busy={busy} onClose={() => setDialog(null)}><form className={`resource-form ${styles.composerForm}`} onSubmit={repost}><label><span>Your perspective <small>optional</small></span><textarea value={repostText} maxLength={5000} disabled={busy} rows={4} onChange={(event) => setRepostText(event.target.value)} placeholder="Why might this be useful to someone in your network?" /></label><blockquote className={styles.contextQuote}>{post.sanitizedBody.slice(0, 280)}{post.sanitizedBody.length > 280 ? "…" : ""}</blockquote><p className={styles.privacyNote}><ShieldCheck size={15} />Reposts are visible to everyone on Kinlume.</p>{error ? <p className={styles.error} role="alert">{error}</p> : null}<footer><Button type="button" variant="quiet" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Sharing…" : "Repost signal"}<Repeat2 size={15} /></Button></footer></form></ResourceDialog> : null}
    {dialog === "link" ? <ResourceDialog title="Share this signal" description="Only people allowed by the post's audience can open it. No private post text is included in the shared link." onClose={() => setDialog(null)}><div className={`resource-form ${styles.composerForm}`}><label><span>Post link</span><input readOnly value={link} onFocus={(event) => event.target.select()} /></label><small>Select the link and copy it using your device&apos;s copy command.</small><footer><Button type="button" onClick={() => setDialog(null)}>Done</Button></footer></div></ResourceDialog> : null}
  </article>;
}
