"use client";

import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, Globe2, LockKeyhole, MessageSquarePlus, RefreshCw, Search, Sparkles, UsersRound } from "lucide-react";
import { circlePostSchema } from "@/lib/validation/community";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button, EmptyState, LoadingState, Tag } from "./ui";
import { CircleMemberManager } from "./circle-membership";
import { CirclePostList, type CircleAuthor, type CirclePost } from "./circle-post-list";
import { ResourceDialog } from "./resource-dialog";
import styles from "./circle-detail.module.css";

type CircleMember = { id: string; role: string; user: CircleAuthor };
type Circle = {
  id: string; name: string; description: string; rules: string; memberCount: number; tags: string[];
  category?: string; visibility?: "PUBLIC" | "PRIVATE" | "INVITE_ONLY"; preview?: boolean;
  members?: CircleMember[];
  viewerMembership?: { status: string; role: string; invitedAt?: string | null } | null;
};
type Tab = "discussions" | "about" | "members" | "manage";
type DiscussionFilters = { q: string; type: string; view: string; sort: string };
const defaultFilters: DiscussionFilters = { q: "", type: "", view: "all", sort: "newest" };
type PostPage = { posts: CirclePost[]; nextCursor?: string | null };
function errorMessage(error: unknown, fallback: string) { return error instanceof NexusApiError ? error.message : fallback; }
function memberName(user: CircleAuthor) { return [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(" ") || "Kinlume member"; }

function MemberRow({ member }: { member: CircleMember }) {
  const name = memberName(member.user);
  const [photoFailed, setPhotoFailed] = useState(false);
  return <li className={styles.memberRow}>
    <Avatar name={name} initials={name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("")} size="sm" src={!photoFailed ? member.user.profile?.avatarUrl ?? undefined : undefined} onPhotoError={() => setPhotoFailed(true)} />
    <div>{member.user.id ? <Link href={`/profile/${encodeURIComponent(member.user.id)}`}>{name}</Link> : <strong>{name}</strong>}{member.user.profile?.headline ? <p>{member.user.profile.headline}</p> : null}</div>
    <span>{member.role === "OWNER" ? "Owner" : member.role === "MODERATOR" ? "Moderator" : "Member"}</span>
  </li>;
}

function CircleMembers({ members }: { members: CircleMember[] }) {
  const [query, setQuery] = useState("");
  const filtered = members.filter((member) => `${memberName(member.user)} ${member.user.profile?.headline ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className={styles.members} aria-label="Circle members">
    <header className={styles.sectionHeading}><div><h2>Members</h2><p>Get to know the people in this community.</p></div><span>{members.length === 100 ? "Showing 100" : `${members.length} shown`}</span></header>
    <label className={styles.memberSearch}><Search size={16} aria-hidden="true" /><input aria-label="Search displayed members" placeholder="Search displayed members" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200} /></label>
    <p className={styles.privacyNote}>Only profile details members have made public are shown.</p>
    {filtered.length ? <ul className={styles.memberList}>{filtered.map((member) => <MemberRow key={member.id} member={member} />)}</ul> : <p className={styles.emptyCopy}>{query ? "No displayed members match your search." : "No member profiles are available to show."}</p>}
  </section>;
}

function DiscussionComposer({ circleId, onClose, onCreated }: { circleId: string; onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [type, setType] = useState("DISCUSSION");
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    const parsed = circlePostSchema.safeParse({ type, title: title.trim() || undefined, body });
    if (!parsed.success) { setError("Add a discussion of 1–8,000 characters and keep the title under 180 characters."); return; }
    const controller = new AbortController(); pending.current = controller;
    setPosting(true); setError("");
    try {
      const payload = await apiRequest<{ post: { id: string } }>(`/api/circles/${encodeURIComponent(circleId)}/posts`, { method: "POST", body: JSON.stringify(parsed.data), signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!payload.post?.id) throw new Error("Unconfirmed discussion");
      onCreated();
    } catch (requestError) {
      if (!controller.signal.aborted) setError(errorMessage(requestError, "Discussion could not be published. Your draft is still here."));
    } finally {
      if (pending.current === controller) { pending.current = null; if (!controller.signal.aborted) setPosting(false); }
    }
  }
  return <ResourceDialog title="Start a discussion" description="Share a question, an idea, or something useful with your Circle." onClose={onClose} busy={posting}>
    <form className={`resource-form ${styles.composer}`} onSubmit={submit}>
      <label><span>Title (optional)</span><input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={180} disabled={posting} placeholder="Give your discussion a clear focus" /></label>
      <label><span>Post type</span><select value={type} onChange={(event) => setType(event.target.value)} disabled={posting}><option value="DISCUSSION">Discussion</option><option value="QUESTION">Question</option><option value="UPDATE">Update</option><option value="ACHIEVEMENT">Achievement</option></select></label>
      <label><span>Discussion</span><textarea value={body} onChange={(event) => setBody(event.target.value)} maxLength={8000} rows={5} required disabled={posting} placeholder="What would you like to discuss?" /></label>
      <small>{body.length.toLocaleString("en-US")}/8,000 characters · {type === "QUESTION" ? "Mark your question resolved when you have a useful answer." : "Be specific about the context and the help you need."}</small>
      <small>Keep personal information private and follow the Circle’s rules.</small>
      {error ? <p className="form-notice error" role="alert">{error}</p> : null}
      <footer><Button type="button" variant="quiet" disabled={posting} onClick={onClose}>Cancel</Button><Button type="submit" disabled={posting || !body.trim()}>{posting ? "Publishing…" : "Publish"}</Button></footer>
    </form>
  </ResourceDialog>;
}

// Route changes reset private drafts, fetched content, and in-flight requests.
export function CircleDetail({ circleId, postId }: { circleId: string; postId?: string }) { return <CircleDetailContent key={`${circleId}:${postId ?? ""}`} circleId={circleId} postId={postId} />; }

function CircleDetailContent({ circleId, postId }: { circleId: string; postId?: string }) {
  const router = useRouter();
  const [circle, setCircle] = useState<Circle | null>(null);
  const [posts, setPosts] = useState<CirclePost[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [postError, setPostError] = useState("");
  const [postLoading, setPostLoading] = useState(true);
  const [filters, setFilters] = useState(defaultFilters);
  const [searchDraft, setSearchDraft] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState("");
  const [error, setError] = useState("");
  const [joining, setJoining] = useState(false);
  const [postOpen, setPostOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [tab, setTab] = useState<Tab>("discussions");
  const [summary, setSummary] = useState<{ summary: string; themes: string[] } | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState("");
  const mutation = useRef<AbortController | null>(null);
  const summaryRequest = useRef<AbortController | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const focusAfterReload = useRef(false);
  const pageRequest = useRef<AbortController | null>(null);
  const feedRevision = useRef(0);
  const endpoint = `/api/circles/${encodeURIComponent(circleId)}`;
  const query = new URLSearchParams({ limit: "50" });
  if (filters.q) query.set("q", filters.q);
  if (filters.type) query.set("type", filters.type);
  if (filters.view !== "all") query.set("view", filters.view);
  if (filters.sort !== "newest") query.set("sort", filters.sort);
  const postsUrl = `${endpoint}/posts?${query.toString()}`;
  const joined = circle?.viewerMembership?.status === "ACTIVE";
  const owner = joined && circle?.viewerMembership?.role === "OWNER";
  const invited = circle?.viewerMembership?.status === "PENDING" && Boolean(circle.viewerMembership.invitedAt);

  useEffect(() => () => { mutation.current?.abort(); summaryRequest.current?.abort(); pageRequest.current?.abort(); }, []);
  useEffect(() => {
    if (loading || !focusAfterReload.current) return;
    focusAfterReload.current = false;
    const target = tabsRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    let active = true;
    // The loading view and dialog must finish unmounting before focus returns.
    queueMicrotask(() => { if (active && target?.isConnected) target.focus(); });
    return () => { active = false; };
  }, [loading]);
  useEffect(() => {
    const controller = new AbortController();
    const revision = ++feedRevision.current;
    pageRequest.current?.abort(); pageRequest.current = null;
    apiRequest<{ circle: Circle }>(endpoint, { signal: controller.signal }).then(async (payload) => {
      if (controller.signal.aborted) return;
      setCircle(payload.circle); setLoadError("");
      if (payload.circle.preview) { setPosts([]); setNextCursor(null); setPostError(""); return; }
      try {
        let result: PostPage;
        if (postId) {
          const single = await apiRequest<{ post: CirclePost & { circleId: string } }>(`/api/circle-posts/${encodeURIComponent(postId)}`, { signal: controller.signal });
          if (single.post?.circleId !== circleId) throw new Error("This discussion does not belong to this Circle.");
          result = { posts: [single.post], nextCursor: null };
        } else result = await apiRequest<PostPage>(postsUrl, { signal: controller.signal });
        if (!Array.isArray(result.posts)) throw new Error("Invalid discussions response");
        if (!controller.signal.aborted && revision === feedRevision.current) { setPosts(result.posts); setNextCursor(result.nextCursor ?? null); setPostError(""); }
      } catch (requestError) {
        if (!controller.signal.aborted && revision === feedRevision.current) { setPosts([]); setNextCursor(null); setPostError(errorMessage(requestError, "Discussions could not be loaded.")); }
      }
    }).catch((requestError) => {
      if (!controller.signal.aborted) { setCircle(null); setPosts([]); setLoadError(errorMessage(requestError, "This Circle could not be loaded.")); }
    }).finally(() => { if (!controller.signal.aborted) { setLoading(false); setPostLoading(false); setLoadingMore(false); } });
    return () => controller.abort();
  }, [endpoint, refresh, postsUrl, postId, circleId]);

  function clearSummary() { summaryRequest.current?.abort(); summaryRequest.current = null; setSummary(null); setSummaryError(""); setSummarizing(false); }
  function resetFeed() { pageRequest.current?.abort(); pageRequest.current = null; feedRevision.current += 1; setPosts([]); setNextCursor(null); setMoreError(""); setPostError(""); setLoadingMore(false); setPostLoading(true); clearSummary(); }
  function reload() { resetFeed(); setLoading(true); setRefresh((value) => value + 1); }
  function filterDiscussions(next: DiscussionFilters) { resetFeed(); setFilters(next); setRefresh((value) => value + 1); }
  async function loadMore() {
    if (!nextCursor || pageRequest.current || postLoading) return;
    const controller = new AbortController(); pageRequest.current = controller;
    const revision = feedRevision.current;
    setLoadingMore(true); setMoreError("");
    try {
      const result = await apiRequest<PostPage>(`${postsUrl}&cursor=${encodeURIComponent(nextCursor)}`, { signal: controller.signal });
      if (controller.signal.aborted || revision !== feedRevision.current) return;
      if (!Array.isArray(result.posts) || result.nextCursor === nextCursor) throw new Error("Invalid discussions page");
      setPosts((current) => [...new Map([...current, ...result.posts].map((post) => [post.id, post])).values()]);
      setNextCursor(result.nextCursor ?? null);
    } catch (requestError) {
      if (!controller.signal.aborted && revision === feedRevision.current) {
        if (requestError instanceof NexusApiError && [401, 403, 404].includes(requestError.status)) { setPosts([]); setNextCursor(null); setPostError(requestError.message); }
        else setMoreError(errorMessage(requestError, "More discussions could not be loaded. Please try again."));
      }
    } finally { if (pageRequest.current === controller) { pageRequest.current = null; if (!controller.signal.aborted) setLoadingMore(false); } }
  }
  function postChanged(updated: CirclePost) {
    clearSummary();
    setPosts((current) => current.flatMap((post) => {
      if (post.id !== updated.id) return [post];
      if (!postId && ((filters.view === "saved" && !updated.saved) || (filters.view === "unanswered" && updated.isResolved) || (filters.type && updated.type !== filters.type))) return [];
      return [updated];
    }).sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || (filters.sort === "oldest" ? 1 : -1) * (a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))));
  }
  async function membership(action: "join" | "leave" | "accept" | "decline") {
    if (mutation.current) return;
    clearSummary();
    const controller = new AbortController(); mutation.current = controller;
    setJoining(true); setError("");
    try {
      const invitation = action === "accept" || action === "decline";
      const payload = await apiRequest<{ member: { status: string } }>(`${endpoint}/${invitation ? "invitation" : "join"}`, {
        method: action === "leave" ? "DELETE" : "POST", signal: controller.signal,
        ...(action === "leave" ? {} : { body: JSON.stringify(invitation ? { accept: action === "accept" } : {}) }),
      });
      if (controller.signal.aborted) return;
      const expected = action === "join" ? ["ACTIVE", "PENDING"] : action === "accept" ? ["ACTIVE"] : ["LEFT"];
      if (!expected.includes(payload.member?.status)) throw new Error("Unconfirmed membership");
      setLeaveOpen(false); setPostOpen(false);
      if (action === "decline" || (action === "leave" && circle?.visibility !== "PUBLIC")) { setCircle(null); setPosts([]); router.push("/circles"); }
      else { setTab("discussions"); focusAfterReload.current = true; reload(); }
    } catch (requestError) {
      if (!controller.signal.aborted) setError(errorMessage(requestError, "Circle membership could not be updated. Please try again."));
    } finally {
      if (mutation.current === controller) { mutation.current = null; if (!controller.signal.aborted) setJoining(false); }
    }
  }
  async function summarize() {
    if (summaryRequest.current || !joined || !posts.length) return;
    const controller = new AbortController(); summaryRequest.current = controller;
    setSummarizing(true); setSummaryError("");
    try {
      const payload = await apiRequest<unknown>(`${endpoint}/summary`, { method: "POST", signal: controller.signal });
      if (controller.signal.aborted) return;
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      const value = root && typeof root.summary === "object" && root.summary !== null ? root.summary as Record<string, unknown> : null;
      if (!value || typeof value.summary !== "string" || !value.summary.trim()) throw new Error("Invalid summary");
      setSummary({ summary: value.summary, themes: Array.isArray(value.themes) ? value.themes.filter((item): item is string => typeof item === "string") : [] });
    } catch (requestError) {
      if (!controller.signal.aborted) setSummaryError(errorMessage(requestError, "A summary could not be generated. Please try again."));
    } finally {
      if (summaryRequest.current === controller) { summaryRequest.current = null; if (!controller.signal.aborted) setSummarizing(false); }
    }
  }

  const tabs: { id: Tab; label: string }[] = [{ id: "discussions", label: "Discussions" }, { id: "about", label: "About" }, { id: "members", label: "Members" }, ...(owner ? [{ id: "manage" as const, label: "Manage" }] : [])];
  const activeTab = tab === "manage" && !owner ? "discussions" : tab;
  function tabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index - 1 + tabs.length) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault(); const target = tabs[next]; if (!target) return;
    setTab(target.id); tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  if (loading) return <div className={`circle-detail-page ${styles.page}`}><LoadingState label="Loading Circle…" /></div>;
  if (loadError || !circle) return <div className={`circle-detail-page ${styles.page}`}><Link className={styles.back} href="/circles"><ArrowLeft size={14} aria-hidden="true" /> All Circles</Link><div className={styles.surface}><EmptyState title="Circle unavailable" description={loadError || "This Circle may be private."} action={<><Button onClick={reload}>Try again</Button><Button variant="secondary" disabled={joining} onClick={() => void membership("join")}>Request access</Button></>} /></div>{error ? <p className="form-notice error" role="alert">{error}</p> : null}</div>;

  return <div className={`circle-detail-page ${styles.page}`}>
    <Link className={styles.back} href="/circles"><ArrowLeft size={14} aria-hidden="true" /> All Circles</Link>
    <section className={`circle-detail-header ${styles.header}`} aria-label="Circle overview">
      <div className={styles.identity}><span className={styles.symbol} aria-hidden="true"><UsersRound size={24} /></span><div><h1>{circle.name}</h1><div className={styles.meta}>{circle.category ? <span>{circle.category}</span> : null}{circle.visibility ? <span>{circle.visibility === "PUBLIC" ? <Globe2 size={13} aria-hidden="true" /> : <LockKeyhole size={13} aria-hidden="true" />}{circle.visibility === "PUBLIC" ? "Public Circle" : circle.visibility === "PRIVATE" ? "Private Circle" : "Invite-only Circle"}</span> : null}{!circle.preview ? <span>{circle.memberCount.toLocaleString("en-US")} {circle.memberCount === 1 ? "member" : "members"}</span> : null}</div></div></div>
      <div className={styles.headerActions}>{joined ? <><span className={styles.joined}><Check size={14} aria-hidden="true" /> {owner ? "Owner" : "Joined"}</span><Button onClick={() => setPostOpen(true)}><MessageSquarePlus size={16} aria-hidden="true" /> Start discussion</Button></> : !circle.preview ? <Button onClick={() => void membership("join")} disabled={joining || circle.viewerMembership?.status === "PENDING" || circle.viewerMembership?.status === "REMOVED" || circle.visibility === "INVITE_ONLY"}>{joining ? "Joining…" : circle.viewerMembership?.status === "PENDING" ? "Request pending" : circle.viewerMembership?.status === "REMOVED" ? "Membership unavailable" : circle.visibility === "INVITE_ONLY" ? "Invite only" : "Join Circle"}</Button> : null}</div>
    </section>
    {error && !leaveOpen ? <p className="form-notice error" role="alert">{error}</p> : null}
    {invited ? <section className={styles.accessNotice}><div><h2>You have been invited</h2><p>{circle.preview ? "Review the community rules below. Discussions remain private until you accept." : "Review the community rules before joining. Public discussions are available to read."}</p></div><div><Button disabled={joining} onClick={() => void membership("accept")}>Accept invitation</Button><Button variant="secondary" disabled={joining} onClick={() => void membership("decline")}>Decline invitation</Button></div></section> : circle.preview ? <section className={styles.accessNotice}><div><h2>Access requested</h2><p>Your access request is awaiting the owner’s approval.</p></div><Button disabled={joining} variant="secondary" onClick={() => void membership("leave")}>Withdraw request</Button></section> : null}
    {circle.preview ? <section className={`${styles.surface} ${styles.about}`}><h2>Community rules</h2><p>{circle.rules}</p></section> : <>
      <div className={styles.tabs} role="tablist" aria-label="Circle sections" ref={tabsRef}>{tabs.map((item, index) => <button key={item.id} id={`circle-tab-${item.id}`} type="button" role="tab" aria-selected={activeTab === item.id} aria-controls={`circle-panel-${item.id}`} tabIndex={activeTab === item.id ? 0 : -1} onClick={() => setTab(item.id)} onKeyDown={(event) => tabKeys(event, index)}>{item.label}</button>)}</div>
      {tabs.filter((item) => item.id !== activeTab).map((item) => <section key={item.id} id={`circle-panel-${item.id}`} role="tabpanel" aria-labelledby={`circle-tab-${item.id}`} hidden />)}
      <section className={styles.panel} id={`circle-panel-${activeTab}`} role="tabpanel" aria-labelledby={`circle-tab-${activeTab}`} tabIndex={0}>
        {activeTab === "discussions" ? <>
          <header className={styles.sectionHeading}><div><h2>Discussion</h2><p>Questions, ideas, and useful exchange.</p></div>{!postError && !postLoading ? <span>{posts.length} {posts.length === 1 ? "discussion" : "discussions"}{nextCursor ? " shown" : ""}</span> : null}</header>
          {postId ? <div className={styles.readerNote}>Viewing a shared discussion. <Link href={`/circles/${encodeURIComponent(circleId)}`}>All discussions</Link></div> : <section className={styles.filters} aria-label="Find discussions">
            <form className={styles.discussionSearch} role="search" onSubmit={(event) => { event.preventDefault(); filterDiscussions({ ...filters, q: searchDraft.trim() }); }}><label><Search size={16} aria-hidden="true" /><input aria-label="Search discussions" placeholder="Search discussions in this Circle" value={searchDraft} maxLength={200} onChange={(event) => setSearchDraft(event.target.value)} /></label><Button type="submit" variant="secondary" aria-label="Search discussions">Search</Button></form>
            <div className={styles.filterRow}>
              <label><span>Type</span><select aria-label="Discussion type" value={filters.type} onChange={(event) => filterDiscussions({ ...filters, type: event.target.value })}><option value="">All types</option><option value="DISCUSSION">Discussions</option><option value="QUESTION">Questions</option><option value="UPDATE">Updates</option><option value="ACHIEVEMENT">Achievements</option></select></label>
              <label><span>Show</span><select aria-label="Discussion view" value={filters.view} onChange={(event) => filterDiscussions({ ...filters, view: event.target.value })}><option value="all">All discussions</option><option value="mine">My posts</option><option value="saved">Saved</option><option value="unanswered">Open questions</option></select></label>
              <label><span>Sort</span><select aria-label="Sort discussions" value={filters.sort} onChange={(event) => filterDiscussions({ ...filters, sort: event.target.value })}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
              <Button variant="quiet" aria-label="Refresh discussions" disabled={postLoading} onClick={() => filterDiscussions(filters)}><RefreshCw size={15} aria-hidden="true" />Refresh</Button>
              {filters.q || filters.type || filters.view !== "all" || filters.sort !== "newest" ? <Button variant="quiet" onClick={() => { setSearchDraft(""); filterDiscussions(defaultFilters); }}>Clear filters</Button> : null}
            </div>
          </section>}
          {!joined ? <div className={styles.readerNote}>You’re viewing this public Circle. Join to start a discussion or add a comment.</div> : null}
          {postLoading ? <LoadingState label="Loading discussions…" /> : postError ? <div className={styles.surface}><EmptyState title="Discussions unavailable" description={postError} action={<Button variant="secondary" onClick={reload}>Retry discussions</Button>} /></div> : posts.length ? <CirclePostList posts={posts} joined={joined} onPostChanged={postChanged} onPostDeleted={(id) => { clearSummary(); setPosts((current) => current.filter((post) => post.id !== id)); }} onCommentAdded={(postId) => { clearSummary(); setPosts((current) => current.map((post) => post.id === postId ? { ...post, _count: { ...post._count, comments: post._count.comments + 1 } } : post)); }} /> : <div className={styles.surface}><EmptyState title={postId ? "Discussion no longer available" : filters.q || filters.type || filters.view !== "all" ? "No matching discussions" : "No discussion yet"} description={postId ? "It may have been removed. Return to all discussions to continue." : filters.q || filters.type || filters.view !== "all" ? "Try another search or clear the filters." : "Start with a specific question or useful observation."} /></div>}
          {!postLoading && !postError && nextCursor ? <div className={styles.pagination}>{moreError ? <p className="inline-error" role="alert">{moreError}</p> : null}<Button variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading more…" : "Load more discussions"}</Button></div> : null}
          <details className={styles.rules}><summary>Community rules<ChevronDown size={15} aria-hidden="true" /></summary><p>{circle.rules}</p></details>
          {joined ? <details className={styles.brief}><summary><Sparkles size={16} aria-hidden="true" /><span>Discussion brief</span><ChevronDown size={15} aria-hidden="true" /></summary><div><p>Catch up on the discussions in {circle.name}.</p>{summary ? <div role="status"><p>{summary.summary}</p><div className={styles.themes}>{[...new Set(summary.themes)].map((theme) => <Tag key={theme}>{theme}</Tag>)}</div></div> : null}{summaryError ? <p className="inline-error" role="alert">{summaryError}</p> : null}<Button variant="secondary" onClick={() => void summarize()} disabled={summarizing || !posts.length || Boolean(postError)}>{summarizing ? "Summarizing…" : summary ? "Refresh summary" : "Generate summary"}</Button></div></details> : null}
        </> : activeTab === "about" ? <section className={`${styles.surface} ${styles.about}`}><h2>About this Circle</h2><p>{circle.description}</p>{circle.tags.length ? <div className={styles.themes}>{[...new Set(circle.tags)].map((tag) => <Tag key={tag}>{tag}</Tag>)}</div> : null}<hr /><h2>Community rules</h2><p>{circle.rules}</p>{joined && !owner ? <footer><span>You control the communities you belong to.</span><Button variant="quiet" onClick={() => { setError(""); setLeaveOpen(true); }}>Leave Circle</Button></footer> : null}</section> : activeTab === "members" ? <CircleMembers members={circle.members ?? []} /> : owner ? <CircleMemberManager circleId={circleId} onChange={() => { clearSummary(); setRefresh((value) => value + 1); }} /> : null}
      </section>
    </>}
    {postOpen && joined ? <DiscussionComposer circleId={circleId} onClose={() => setPostOpen(false)} onCreated={() => { setPostOpen(false); setTab("discussions"); setFilters(defaultFilters); setSearchDraft(""); focusAfterReload.current = true; if (postId) router.push(`/circles/${encodeURIComponent(circleId)}`); else reload(); }} /> : null}
    {leaveOpen ? <ResourceDialog title="Leave this Circle?" description={`You will leave ${circle.name}. Private discussions and group access require membership.`} onClose={() => setLeaveOpen(false)} busy={joining}><div className={`resource-form ${styles.composer}`}>{error ? <p className="form-notice error" role="alert">{error}</p> : null}<footer><Button variant="secondary" disabled={joining} onClick={() => setLeaveOpen(false)}>Cancel</Button><Button variant="danger" disabled={joining} onClick={() => void membership("leave")}>{joining ? "Leaving…" : "Confirm leave Circle"}</Button></footer></div></ResourceDialog> : null}
  </div>;
}
