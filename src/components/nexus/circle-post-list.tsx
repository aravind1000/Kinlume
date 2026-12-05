"use client";

import { FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { LoaderCircle, MessageCircle } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button } from "./ui";
import { ContentMenu, HelpfulButton, SavePostButton, parseReaction, type CirclePermissions, type CircleReaction } from "./circle-content-controls";
import styles from "./circle-post-list.module.css";

export type CircleAuthor = {
  id?: string;
  profile?: {
    firstName?: string | null;
    lastName?: string | null;
    headline?: string | null;
    avatarUrl?: string | null;
  } | null;
};

export type CirclePost = {
  id: string;
  circleId?: string;
  title?: string | null;
  sanitizedBody: string;
  type: string;
  createdAt: string;
  author?: CircleAuthor | null;
  _count: { comments: number };
  viewer?: CirclePermissions;
  reaction?: CircleReaction;
  editedAt?: string | null;
  isPinned?: boolean;
  isLocked?: boolean;
  isResolved?: boolean;
  saved?: boolean;
};

type CircleComment = { id: string; postId?: string; parentId?: string | null; sanitizedBody: string; createdAt: string; author?: CircleAuthor | null; viewer?: CirclePermissions; reaction?: CircleReaction; editedAt?: string | null; _count?: { replies: number } };
type CircleCommentChange = Pick<CircleComment, "id"> & Partial<CircleComment>;
const dateFormat = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fullDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
function errorMessage(error: unknown, fallback: string) { return error instanceof NexusApiError ? error.message : fallback; }
function record(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null; }

function parseAuthor(value: unknown): CircleAuthor | undefined {
  const author = record(value);
  if (!author) return undefined;
  const profile = record(author.profile);
  const field = (name: string) => typeof profile?.[name] === "string" ? profile[name] as string : null;
  return { id: typeof author.id === "string" ? author.id : undefined, profile: profile ? { firstName: field("firstName"), lastName: field("lastName"), headline: field("headline"), avatarUrl: field("avatarUrl") } : null };
}

function parsePermissions(value: unknown): CirclePermissions | undefined {
  const source = record(value); if (!source) return undefined;
  return { ...Object.fromEntries(["canEdit", "canDelete", "canModerate", "canComment", "canReact", "canSave", "canResolve"].map((key) => [key, source[key] === true])), canReport: typeof source.canReport === "boolean" ? source.canReport : undefined };
}
function parsePost(value: unknown, expectedId: string): CirclePost {
  const post = record(value); const count = record(post?._count);
  if (!post || post.id !== expectedId || typeof post.sanitizedBody !== "string" || typeof post.createdAt !== "string" || typeof post.type !== "string" || typeof count?.comments !== "number") throw new Error("Unconfirmed post update.");
  return { id: expectedId, circleId: typeof post.circleId === "string" ? post.circleId : undefined, title: typeof post.title === "string" ? post.title : null, sanitizedBody: post.sanitizedBody, createdAt: post.createdAt, type: post.type, author: parseAuthor(post.author), _count: { comments: count.comments }, viewer: parsePermissions(post.viewer), reaction: post.reaction ? parseReaction(post.reaction) : undefined, editedAt: typeof post.editedAt === "string" ? post.editedAt : null, isPinned: post.isPinned === true, isLocked: post.isLocked === true, isResolved: post.isResolved === true, saved: post.saved === true };
}
function parseComment(value: unknown, postId: string, requireAssociation = false, parentId?: string): CircleComment {
  const comment = record(value);
  if (!comment || typeof comment.id !== "string" || !comment.id || typeof comment.sanitizedBody !== "string" || typeof comment.createdAt !== "string"
    || (requireAssociation && comment.postId !== postId) || (comment.postId !== undefined && comment.postId !== postId)
    || (parentId ? comment.parentId !== parentId : typeof comment.parentId === "string")) {
    throw new Error("Unconfirmed Circle comment.");
  }
  const counts = record(comment._count);
  return { id: comment.id, postId, parentId: typeof comment.parentId === "string" ? comment.parentId : null, sanitizedBody: comment.sanitizedBody, createdAt: comment.createdAt, author: parseAuthor(comment.author), viewer: parsePermissions(comment.viewer), reaction: comment.reaction ? parseReaction(comment.reaction) : undefined, editedAt: typeof comment.editedAt === "string" ? comment.editedAt : null, _count: { replies: typeof counts?.replies === "number" ? counts.replies : 0 } };
}

function PostDate({ value }: { value: string }) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>Date unavailable</span>;
  return <time dateTime={date.toISOString()} title={`${fullDateFormat.format(date)} UTC`}>{dateFormat.format(date)}</time>;
}

function AuthorIdentity({ author, small = false }: { author?: CircleAuthor | null; small?: boolean }) {
  const [failedAvatar, setFailedAvatar] = useState<string | null>();
  const sharedName = [author?.profile?.firstName, author?.profile?.lastName].filter(Boolean).join(" ").trim();
  const name = sharedName || "Kinlume member";
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const avatarUrl = author?.profile?.avatarUrl || undefined;
  return <div className={`${styles.author}${small ? ` ${styles.smallAuthor}` : ""}`}>
    <Avatar initials={initials} name={name} size="sm" accent="blue" src={failedAvatar === avatarUrl ? undefined : avatarUrl} onPhotoError={() => setFailedAvatar(avatarUrl)} />
    <div><strong>{sharedName && author?.id ? <Link href={`/profile/${encodeURIComponent(author.id)}`}>{name}</Link> : name}</strong>{!small && author?.profile?.headline ? <span>{author.profile.headline}</span> : null}</div>
  </div>;
}

function PostComments({ postId, joined, locked = false, parentId, onAdded, onDeleted, onPostingChange }: { postId: string; joined: boolean; locked?: boolean; parentId?: string; onAdded: () => void; onDeleted: () => void; onPostingChange: (threadId: string, busy: boolean) => void }) {
  const fieldId = useId();
  const signalPosting = useCallback((busy: boolean) => onPostingChange(fieldId, busy), [fieldId, onPostingChange]);
  const [comments, setComments] = useState<CircleComment[]>([]);
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submissionNotice, setSubmissionNotice] = useState("");
  const [accessDenied, setAccessDenied] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const postingRef = useRef(false);
  const submitController = useRef<AbortController | null>(null);
  const moreController = useRef<AbortController | null>(null);
  const loadRevision = useRef(0);
  const lastSubmittedId = useRef<string | null>(null);
  const endpoint = `/api/circle-posts/${encodeURIComponent(postId)}/comments`;
  const query = `limit=20${parentId ? `&parentId=${encodeURIComponent(parentId)}` : ""}`;
  const revokeAccess = useCallback(() => {
    loadRevision.current += 1; submitController.current?.abort(); moreController.current?.abort(); postingRef.current = false;
    setPosting(false); signalPosting(false); setComments([]); setAccessDenied(true); setLoading(false);
    setLoadingMore(false); setNextCursor(null); setMoreError("");
    lastSubmittedId.current = null; setSubmissionNotice("");
  }, [signalPosting]);

  useEffect(() => () => { submitController.current?.abort(); moreController.current?.abort(); postingRef.current = false; signalPosting(false); }, [postId, parentId, signalPosting]);
  useEffect(() => {
    const controller = new AbortController();
    const revision = ++loadRevision.current;
    apiRequest<unknown>(`${endpoint}?${query}`, { signal: controller.signal }).then((payload) => {
      const root = record(payload);
      if (!root || !Array.isArray(root.comments)) throw new Error("Invalid Circle comments.");
      const returned = root.comments.map((comment) => parseComment(comment, postId, false, parentId));
      if (controller.signal.aborted || revision !== loadRevision.current) return;
      // This GET started after the latest confirmed mutation: its authorized
      // projection is authoritative, including comments removed by moderation.
      // A POST confirmed after this GET started advances loadRevision below,
      // so the older response cannot erase that newly confirmed comment.
      setComments([...new Map(returned.map((comment) => [comment.id, comment])).values()]);
      setNextCursor(typeof root.nextCursor === "string" ? root.nextCursor : null);
      if (lastSubmittedId.current) {
        setSubmissionNotice(returned.some((comment) => comment.id === lastSubmittedId.current)
          ? "Comment published."
          : root.nextCursor ? `${parentId ? "Reply" : "Comment"} published. Load more ${parentId ? "replies" : "comments"} to see newer contributions.` : "");
      }
      setAccessDenied(false); setLoadError(""); setLoading(false);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || revision !== loadRevision.current) return;
      if (error instanceof NexusApiError && [401, 403, 404].includes(error.status)) {
        revokeAccess();
      }
      setLoadError(errorMessage(error, "Comments could not be loaded.")); setLoading(false);
    });
    return () => { controller.abort(); };
  }, [endpoint, postId, parentId, query, refresh, revokeAccess]);

  function retryComments() { loadRevision.current += 1; moreController.current?.abort(); moreController.current = null; setLoadingMore(false); setMoreError(""); setLoading(true); setLoadError(""); setRefresh((value) => value + 1); }
  async function loadMore() {
    if (!nextCursor || loading || moreController.current || accessDenied) return;
    const controller = new AbortController(); moreController.current = controller; const revision = loadRevision.current;
    setLoadingMore(true); setMoreError("");
    try {
      const root = record(await apiRequest<unknown>(`${endpoint}?${query}&cursor=${encodeURIComponent(nextCursor)}`, { signal: controller.signal }));
      if (!root || !Array.isArray(root.comments)) throw new Error("Invalid comments page");
      const returned = root.comments.map((value) => parseComment(value, postId, false, parentId));
      if (controller.signal.aborted || revision !== loadRevision.current) return;
      setComments((current) => [...new Map([...current, ...returned].map((comment) => [comment.id, comment])).values()]);
      setNextCursor(typeof root.nextCursor === "string" && root.nextCursor !== nextCursor ? root.nextCursor : null);
    } catch (error: unknown) { if (!controller.signal.aborted && revision === loadRevision.current) { if (error instanceof NexusApiError && [401, 403, 404].includes(error.status)) { revokeAccess(); setLoadError(error.message); } else setMoreError(errorMessage(error, "More comments could not be loaded.")); } }
    finally { if (moreController.current === controller) { moreController.current = null; if (!controller.signal.aborted) setLoadingMore(false); } }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!joined || locked || accessDenied || postingRef.current || !text || text.length > 3000) return;
    const controller = new AbortController();
    submitController.current = controller;
    postingRef.current = true; setPosting(true); signalPosting(true); setSubmitError(""); setSubmissionNotice("");
    try {
      const payload = await apiRequest<unknown>(endpoint, { method: "POST", body: JSON.stringify({ body: text, ...(parentId ? { parentId } : {}) }), signal: controller.signal });
      const comment = parseComment(record(payload)?.comment, postId, true, parentId);
      if (controller.signal.aborted) return;
      loadRevision.current += 1;
      moreController.current?.abort(); moreController.current = null; setLoadingMore(false);
      lastSubmittedId.current = comment.id; setSubmissionNotice("Comment published.");
      setComments((current) => current.some((item) => item.id === comment.id) ? current : [...current, comment]);
      setBody(""); setLoading(true); setRefresh((value) => value + 1); onAdded();
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        const message = errorMessage(error, "Comment could not be published. Your draft is still here.");
        if (error instanceof NexusApiError && [401, 403, 404].includes(error.status)) { revokeAccess(); setLoadError(message); }
        else setSubmitError(message);
      }
    } finally {
      if (!controller.signal.aborted) { postingRef.current = false; setPosting(false); signalPosting(false); }
    }
  }

  function updateComment(value: CircleCommentChange) { loadRevision.current += 1; moreController.current?.abort(); moreController.current = null; setLoading(false); setLoadingMore(false); setComments((current) => current.map((item) => item.id === value.id ? { ...item, ...value } : item)); }
  return <section className={styles.comments} aria-label={parentId ? "Replies" : "Comments"}>
    {loading ? <p className={styles.status} role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />Loading comments…</p> : null}
    {comments.length ? <div className={styles.commentList}>{comments.map((comment) => <CommentRow key={comment.id} comment={comment} postId={postId} joined={joined && !accessDenied} locked={locked} parentId={parentId} onChanged={updateComment} onDeleted={() => { setComments((current) => current.filter((item) => item.id !== comment.id)); onDeleted(); retryComments(); }} onReplyDeleted={onDeleted} onAdded={onAdded} onDenied={() => { revokeAccess(); setLoadError("Comment access changed. Retry to check your access."); }} onPostingChange={onPostingChange} />)}</div> : !loading && !loadError ? <p className={styles.status}>{parentId ? "No replies yet." : "No comments yet."}</p> : null}
    {nextCursor ? <Button type="button" variant="quiet" disabled={loadingMore || loading || posting} onClick={() => void loadMore()}>{loadingMore ? "Loading more…" : parentId ? "Load more replies" : "Load more comments"}</Button> : null}
    {moreError ? <p className={styles.error} role="alert">{moreError}</p> : null}
    {loadError ? <div className={styles.error} role="alert"><p>{loadError}</p><Button type="button" variant="quiet" onClick={retryComments}>{parentId ? "Retry replies" : "Retry comments"}</Button></div> : null}
    {submissionNotice ? <p className={styles.status} role="status">{submissionNotice}</p> : null}
    {joined && !locked && !accessDenied ? <form className={styles.composer} onSubmit={submit}>
      <label htmlFor={fieldId}>{parentId ? "Your reply" : "Your comment"}</label>
      <textarea id={fieldId} rows={2} required maxLength={3000} placeholder="Add something useful to the conversation…" value={body} disabled={posting} onChange={(event) => setBody(event.target.value)} />
      {submitError ? <p className={styles.error} role="alert">{submitError}</p> : null}
      <div><span>{body.length}/3000</span><Button type="submit" disabled={posting || !body.trim()}>{posting ? <><LoaderCircle size={13} className="spin" aria-hidden="true" />Posting…</> : parentId ? "Post reply" : "Post comment"}</Button></div>
    </form> : <p className={styles.status}>{accessDenied ? "Commenting is unavailable. Retry comments to check your access." : locked ? "This discussion is locked. New comments and replies are paused." : "Join this Circle to comment."}</p>}
  </section>;
}

function CommentRow({ comment, postId, joined, locked, parentId, onChanged, onDeleted, onReplyDeleted, onAdded, onDenied, onPostingChange }: { comment: CircleComment; postId: string; joined: boolean; locked: boolean; parentId?: string; onChanged: (comment: CircleCommentChange) => void; onDeleted: () => void; onReplyDeleted: () => void; onAdded: () => void; onDenied: () => void; onPostingChange: (threadId: string, busy: boolean) => void }) {
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [replyPosting, setReplyPosting] = useState(false);
  const signalReplyPosting = useCallback((threadId: string, busy: boolean) => { setReplyPosting(busy); onPostingChange(threadId, busy); }, [onPostingChange]);
  const [replyCount, setReplyCount] = useState({ base: comment._count?.replies ?? 0, count: comment._count?.replies ?? 0 });
  const currentReplyCount = replyCount.base === (comment._count?.replies ?? 0) ? replyCount.count : comment._count?.replies ?? 0;
  const endpoint = `/api/circle-comments/${encodeURIComponent(comment.id)}`;
  function changed(value: unknown) { const next = parseComment(value, postId, true, parentId); if (next.id !== comment.id) throw new Error("Unexpected comment update"); onChanged(next); }
  return <article className={styles.comment} data-comment-id={comment.id}>
    <div className={styles.commentHeader}><AuthorIdentity author={comment.author} small /><ContentMenu kind="comment" id={comment.id} body={comment.sanitizedBody} viewer={comment.viewer} onChanged={changed} onDeleted={onDeleted} onDenied={onDenied} /></div>
    <div className={styles.commentBody}><p>{comment.sanitizedBody}</p><PostDate value={comment.createdAt} />{comment.editedAt ? <span className={styles.edited}> · Edited</span> : null}</div>
    <div className={styles.commentActions}>
      {comment.reaction ? <HelpfulButton endpoint={endpoint} reaction={comment.reaction} allowed={joined && comment.viewer?.canReact === true} onChange={(reaction) => onChanged({ id: comment.id, reaction })} onDenied={onDenied} /> : null}
      {!parentId ? <>{joined && !locked ? <button type="button" onClick={() => setRepliesOpen(true)}>Reply</button> : null}{currentReplyCount > 0 || repliesOpen ? <button type="button" aria-expanded={repliesOpen} disabled={replyPosting} onClick={() => setRepliesOpen((value) => !value)}>{repliesOpen ? "Hide replies" : `View replies (${currentReplyCount})`}</button> : null}</> : null}
    </div>
    {!parentId && repliesOpen ? <div className={styles.replies}><PostComments postId={postId} parentId={comment.id} joined={joined} locked={locked} onAdded={() => { setReplyCount((current) => ({ base: comment._count?.replies ?? 0, count: (current.base === (comment._count?.replies ?? 0) ? current.count : comment._count?.replies ?? 0) + 1 })); onAdded(); }} onDeleted={() => { setReplyCount((current) => ({ base: comment._count?.replies ?? 0, count: Math.max(0, (current.base === (comment._count?.replies ?? 0) ? current.count : comment._count?.replies ?? 0) - 1) })); onReplyDeleted(); }} onPostingChange={signalReplyPosting} /></div> : null}
  </article>;
}

type CirclePostListProps = { posts: CirclePost[]; joined: boolean; onCommentAdded?: (postId: string) => void; onPostChanged?: (post: CirclePost) => void; onPostDeleted?: (id: string) => void };
function CirclePostCard({ post: originalPost, joined, onCommentAdded, onPostChanged, onPostDeleted }: Omit<CirclePostListProps, "posts"> & { post: CirclePost }) {
  const [modified, setModified] = useState<{ source: CirclePost; value: CirclePost } | null>(null);
  const post = modified?.source === originalPost ? modified.value : originalPost;
  const [deleted, setDeleted] = useState(false);
  const [denied, setDenied] = useState(false);
  const contentId = useId();
  const commentsId = useId();
  const [expanded, setExpanded] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [busyThreads, setBusyThreads] = useState<Set<string>>(() => new Set());
  const posting = busyThreads.size > 0;
  const handleThreadPosting = useCallback((threadId: string, busy: boolean) => {
    setBusyThreads((current) => {
      if (current.has(threadId) === busy) return current;
      const next = new Set(current);
      if (busy) next.add(threadId); else next.delete(threadId);
      return next;
    });
  }, []);
  const [localCommentCount, setLocalCommentCount] = useState({ base: post._count.comments, count: post._count.comments });
  const count = localCommentCount.base === post._count.comments ? localCommentCount.count : post._count.comments;
  const latestPost = useRef({ source: originalPost, value: post });
  useEffect(() => { latestPost.current = { source: originalPost, value: { ...post, _count: { ...post._count, comments: count } } }; }, [originalPost, post, count]);
  const longBody = post.sanitizedBody.length > 240 || post.sanitizedBody.split("\n").length > 4;
  const longTitle = (post.title?.length ?? 0) > 90;
  const expandable = longBody || longTitle;
  const postType = ({ DISCUSSION: "Discussion", QUESTION: "Question", UPDATE: "Update", ACHIEVEMENT: "Achievement", POLL: "Poll" } as Record<string, string>)[post.type] || "Discussion";
  function updated(next: CirclePost) { const value = { source: latestPost.current.source, value: next }; latestPost.current = value; setModified(value); onPostChanged?.(next); }
  function updateFields(patch: Partial<CirclePost>) { updated({ ...latestPost.current.value, ...patch }); }
  function commentAdded() { const current = latestPost.current.value; const nextCount = current._count.comments + 1; latestPost.current = { ...latestPost.current, value: { ...current, _count: { ...current._count, comments: nextCount } } }; setLocalCommentCount({ base: post._count.comments, count: nextCount }); onCommentAdded?.(post.id); }
  function commentDeleted() { const current = latestPost.current.value; const nextCount = Math.max(0, current._count.comments - 1); setLocalCommentCount({ base: post._count.comments, count: nextCount }); updateFields({ _count: { ...current._count, comments: nextCount } }); }
  function denyAccess() { setDenied(true); setCommentsOpen(false); }
  if (deleted) return null;
  if (denied) return <article className={`circle-post-card ${styles.post}`} data-post-id={post.id}><p className={styles.error} role="alert">This post is no longer available for interaction. Refresh the Circle to check your access.</p></article>;
  const canComment = joined && post.viewer?.canComment !== false && !post.isLocked;
  return <article className={`circle-post-card ${styles.post}`} data-post-id={post.id} id={`post-${post.id}`}>
    <header className={styles.header}><AuthorIdentity author={post.author} /><div className={styles.postMeta}><span>{postType}</span><PostDate value={post.createdAt} />{post.editedAt ? <span>Edited</span> : null}</div><ContentMenu kind="post" id={post.id} body={post.sanitizedBody} title={post.title} viewer={post.viewer} post={post} onChanged={(value) => updated(parsePost(value, post.id))} onDeleted={() => { setDeleted(true); onPostDeleted?.(post.id); }} onDenied={denyAccess} /></header>
    {post.isPinned || post.isLocked || post.isResolved ? <div className={styles.postBadges}>{post.isPinned ? <span>Pinned</span> : null}{post.isLocked ? <span>Locked discussion</span> : null}{post.isResolved ? <span>Resolved</span> : null}</div> : null}
    <div id={contentId}>
      {post.title ? <h3 className={`${styles.title}${longTitle && !expanded ? ` ${styles.titleCollapsed}` : ""}`}>{post.title}</h3> : null}
      <p className={`${styles.body}${longBody && !expanded ? ` ${styles.collapsed}` : ""}`}>{post.sanitizedBody}</p>
    </div>
    {expandable ? <button type="button" className={styles.expand} aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded((value) => !value)}>{expanded ? "Show less" : "Show more"}</button> : null}
    <footer className={styles.actions}>{post.reaction ? <HelpfulButton endpoint={`/api/circle-posts/${encodeURIComponent(post.id)}`} reaction={post.reaction} allowed={joined && post.viewer?.canReact === true} onChange={(reaction) => updateFields({ reaction })} onDenied={denyAccess} /> : null}<Button type="button" variant="quiet" aria-expanded={commentsOpen} aria-controls={commentsOpen ? commentsId : undefined} disabled={posting} onClick={() => setCommentsOpen((value) => !value)}><MessageCircle size={15} aria-hidden="true" />{commentsOpen ? "Hide comments" : `Comments (${count})`}</Button>{post.saved !== undefined ? <SavePostButton postId={post.id} saved={post.saved} allowed={joined && post.viewer?.canSave === true} onChange={(saved) => updateFields({ saved })} onDenied={denyAccess} /> : null}{commentsOpen ? <span aria-live="polite">{count} {count === 1 ? "comment" : "comments"}</span> : null}</footer>
    {commentsOpen ? <div id={commentsId}><PostComments key={`${canComment ? "member" : "guest"}:${Boolean(post.isLocked)}`} postId={post.id} joined={joined} locked={Boolean(post.isLocked) || (joined && post.viewer?.canComment === false)} onAdded={commentAdded} onDeleted={commentDeleted} onPostingChange={handleThreadPosting} /></div> : null}
  </article>;
}

export function CirclePostList({ posts, ...props }: CirclePostListProps) {
  return <div className={`circle-posts ${styles.list}`}>{posts.map((post) => <CirclePostCard key={post.id} post={post} {...props} />)}</div>;
}
