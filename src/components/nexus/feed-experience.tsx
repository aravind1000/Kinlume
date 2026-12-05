"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Bookmark, CircleHelp, Compass, HandHeart, Lightbulb, LoaderCircle, PencilLine, RefreshCw, Search, Sparkles, Sprout, UsersRound, X } from "lucide-react";
import { SIGNAL_KINDS, type FeedView, type SignalKind, type SignalPost } from "@/domain/feed";
import { apiRequest } from "./api-client";
import { FeedComposer } from "./feed-composer";
import { FeedPostCard } from "./feed-post";
import { signalAuthorSchema, signalFeedSchema, signalReceiptSchema, validated } from "./feed-data";
import { FeedAvatar, feedDenied, feedError, signalLabels } from "./feed-ui";
import styles from "./feed.module.css";

const views: { value: FeedView; label: string }[] = [
  { value: "all", label: "Latest" }, { value: "connections", label: "Connections" },
  { value: "help", label: "Open to help" }, { value: "saved", label: "Saved" }, { value: "mine", label: "My posts" },
];
const emptyCopy: Record<FeedView, { title: string; description: string }> = {
  all: { title: "Every connection starts with a signal.", description: "Share what you're learning, making, or looking for. Give someone a reason to say hello." },
  connections: { title: "Your network is just getting started.", description: "Updates from your active connections will appear here. Discover someone who shares your direction." },
  help: { title: "Nothing needs a hand right now.", description: "Open questions, offers, and projects will appear here. You can start by offering what you know." },
  saved: { title: "Keep the signals worth coming back to.", description: "Save a post using its bookmark. Only you can see your saved list." },
  mine: { title: "What is your next chapter?", description: "A work-in-progress, a small win, or a good question is enough. Your first signal belongs here." },
};

export function FeedExperience({ postId, initialView = "all" }: { postId?: string; initialView?: FeedView }) {
  const [view, setView] = useState<FeedView>(initialView); const [kind, setKind] = useState<SignalKind | "">("");
  const [search, setSearch] = useState(""); const [query, setQuery] = useState("");
  const [posts, setPosts] = useState<SignalPost[]>([]); const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [unavailable, setUnavailable] = useState(false);
  const [author, setAuthor] = useState<SignalPost["author"] | null>(null);
  const [composer, setComposer] = useState<SignalKind | null>(null); const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => { const timeout = window.setTimeout(() => setQuery(search.trim()), 300); return () => window.clearTimeout(timeout); }, [search]);
  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ user?: unknown }>("/api/me", { signal: controller.signal }).then((payload) => { const result = signalAuthorSchema.safeParse(payload.user); if (result.success && !controller.signal.aborted) setAuthor(result.data); }).catch(() => { /* Posting still works if the decorative identity cannot be fetched. */ });
    return () => controller.abort();
  }, []);
  const load = useCallback(async (next?: string) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller; setLoading(true); setError(""); setUnavailable(false);
    try {
      if (postId) {
        const result = validated(signalReceiptSchema, await apiRequest<unknown>(`/api/posts/${encodeURIComponent(postId)}`, { signal: controller.signal }));
        if (result.post.id !== postId) throw new Error("Signal association mismatch");
        if (!controller.signal.aborted) { setPosts([result.post]); setCursor(null); }
      } else {
        const parameters = new URLSearchParams({ view, limit: "12", ...(kind ? { kind } : {}), ...(query ? { q: query } : {}), ...(next ? { cursor: next } : {}) });
        const result = validated(signalFeedSchema, await apiRequest<unknown>(`/api/feed?${parameters}`, { signal: controller.signal }));
        if (!controller.signal.aborted) { setPosts((previous) => next ? [...previous, ...result.posts.filter((post) => !previous.some((old) => old.id === post.id))] : result.posts); setCursor(result.nextCursor); }
      }
    } catch (value) { if (!controller.signal.aborted) { setError(feedError(value, "The feed couldn't be loaded. Please try again.")); if (postId || feedDenied(value)) { setPosts([]); setCursor(null); setUnavailable(true); } } }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [postId, view, kind, query]);
  useEffect(() => { let subscribed = true; queueMicrotask(() => { if (subscribed) { setPosts([]); setCursor(null); void load(); } }); return () => { subscribed = false; request.current?.abort(); }; }, [load]);
  function changed(post: SignalPost) {
    setPosts((current) => current.flatMap((item) => {
      if (item.id !== post.id) return [item];
      if (!postId && ((view === "saved" && !post.saved) || (view === "help" && post.isResolved) || (kind && post.kind !== kind))) return [];
      return [post];
    }));
  }
  function created(post: SignalPost) {
    setNotice(post.original ? "Signal reposted. Its original audience is always respected." : "Your signal is live. Let a useful conversation find you.");
    if (postId) return;
    setView(post.visibility === "PRIVATE" ? "mine" : "all"); setKind(""); setSearch(""); setQuery("");
    setPosts((current) => [post, ...current.filter((item) => item.id !== post.id)]);
  }
  function deleted(id: string) { setPosts((current) => current.filter((item) => item.id !== id && item.original?.id !== id)); if (postId === id) setUnavailable(true); }
  const filtered = Boolean(query || kind);
  return <div className={styles.page}>
    <header className={styles.heading}><div>{postId ? <Link className={styles.backLink} href="/feed"><ArrowLeft size={14} />Back to feed</Link> : <span className={styles.eyebrow}><Sparkles size={14} aria-hidden="true" />KINLUME SIGNALS</span>}<h1>{postId ? "One signal. New possibilities." : "Small updates. Real possibilities."}</h1><p>{postId ? "The useful conversations are often the ones you didn't expect." : "What people are building, learning, and putting into the world."}</p></div>{!postId ? <button className={styles.refresh} type="button" disabled={loading} onClick={() => void load()} aria-label="Refresh feed"><RefreshCw size={16} aria-hidden="true" /><span>Refresh</span></button> : null}</header>
    <div className={styles.layout}><div className={styles.main}>
      {!postId ? <><section className={styles.composer} aria-label="Create a post"><div>{author ? <FeedAvatar author={author} /> : <span className={styles.composerMark}><PencilLine size={20} aria-hidden="true" /></span>}<button type="button" className={styles.startPost} onClick={() => setComposer("UPDATE")}>Share something worth connecting over…</button></div><div className={styles.composerPrompts}><button type="button" onClick={() => setComposer("BUILDING")}><Sprout size={16} aria-hidden="true" />I&apos;m building</button><button type="button" onClick={() => setComposer("QUESTION")}><CircleHelp size={16} aria-hidden="true" />I have a question</button><button type="button" onClick={() => setComposer("OFFER")}><HandHeart size={16} aria-hidden="true" />I can offer</button></div></section>
        <section className={styles.filters} aria-label="Feed filters"><nav className={styles.tabs} aria-label="Feed views">{views.map((item) => <button type="button" key={item.value} aria-current={item.value === view ? "page" : undefined} onClick={() => setView(item.value)}>{item.label}</button>)}</nav><div className={styles.filterRow}><label className={styles.search}><Search size={15} aria-hidden="true" /><span className="sr-only">Search signals</span><input type="search" value={search} maxLength={200} onChange={(event) => setSearch(event.target.value)} placeholder="Search posts or topics" /></label><label className={styles.kindFilter}><span className="sr-only">Signal type</span><select value={kind} onChange={(event) => setKind(event.target.value as SignalKind | "")}><option value="">All signals</option>{SIGNAL_KINDS.map((value) => <option key={value} value={value}>{signalLabels[value].label}</option>)}</select></label></div></section></> : null}
      {notice ? <div className={styles.notice} role="status"><span>{notice}</span><button type="button" aria-label="Dismiss feed notice" onClick={() => setNotice("")}><X size={16} /></button></div> : null}
      <div className={styles.stream} aria-busy={loading} aria-label="Signals feed">
        {posts.map((post) => <FeedPostCard key={post.id} post={post} detail={Boolean(postId)} onChange={changed} onCreated={created} onDeleted={deleted} />)}
        {loading ? <div className={styles.loading} role="status"><LoaderCircle size={20} className={styles.spin} aria-hidden="true" />Finding the signal…</div> : null}
        {error ? <div className={styles.empty}><CircleHelp size={28} aria-hidden="true" /><h2>{unavailable ? "This signal isn't available." : "We couldn't load your feed."}</h2><p role="alert">{error}</p>{unavailable ? <p>It may have been removed, or its audience may have changed.</p> : null}<button type="button" className={styles.primarySmall} onClick={() => void load(cursor ?? undefined)}>Try again</button></div> : null}
        {!loading && !error && !posts.length ? <div className={styles.empty}><Lightbulb size={30} aria-hidden="true" /><h2>{postId ? "This signal is no longer here." : filtered ? "No signals match those filters." : emptyCopy[view].title}</h2><p>{postId ? "Head back to your feed to find the next conversation." : filtered ? "Try a different topic or clear your filters." : emptyCopy[view].description}</p>{postId ? <Link className={styles.primarySmall} href="/feed">Back to feed</Link> : filtered ? <button type="button" className={styles.primarySmall} onClick={() => { setSearch(""); setKind(""); }}>Clear filters</button> : view === "connections" ? <Link className={styles.primarySmall} href="/discover">Discover people<ArrowUpRight size={14} /></Link> : <button type="button" className={styles.primarySmall} onClick={() => setComposer(view === "help" ? "OFFER" : "UPDATE")}>Share a signal<PencilLine size={14} /></button>}</div> : null}
        {!loading && !error && cursor ? <button className={styles.loadMore} type="button" onClick={() => void load(cursor)}>Load more signals</button> : null}
        {!loading && !error && posts.length > 0 && !cursor && !postId ? <div className={styles.caughtUp}><Sparkles size={18} aria-hidden="true" /><strong>You&apos;re up to date.</strong><p>A good feed is a starting point, not a destination.</p><Link href="/discover">Find someone you should know <ArrowUpRight size={14} /></Link></div> : null}
      </div>
    </div><aside className={styles.rail} aria-label="Beyond the feed"><section className={styles.purposeCard}><span className={styles.railIcon}><HandHeart size={21} aria-hidden="true" /></span><h2>A different kind of feed.</h2><p>You don&apos;t need a polished story. Share the work in progress, ask a real question, or offer something useful.</p><div><strong>From a post to a possibility</strong><p>Spot an open signal. Offer specific help. Connect when it feels right for both of you.</p></div>{!postId ? <button type="button" onClick={() => { setView("help"); setKind(""); setSearch(""); }}>Find a signal you can help with <ArrowUpRight size={14} /></button> : <Link href="/feed">Explore the feed <ArrowUpRight size={14} /></Link>}</section>
      <nav className={styles.railLinks} aria-label="Useful next steps"><Link href="/discover"><Compass size={18} aria-hidden="true" /><span><strong>Find your people</strong><small>People outside your usual circle</small></span><ArrowUpRight size={14} /></Link><Link href="/circles"><UsersRound size={18} aria-hidden="true" /><span><strong>Go a little deeper</strong><small>Conversations around shared interests</small></span><ArrowUpRight size={14} /></Link><Link href="/feed?view=saved"><Bookmark size={18} aria-hidden="true" /><span><strong>Worth coming back to</strong><small>Your saved signals stay private</small></span><ArrowUpRight size={14} /></Link></nav><p className={styles.railFooter}><Link href="/help">Help &amp; safety</Link><span>·</span><Link href="/privacy">Privacy</Link><span>·</span>Kinlume</p>
    </aside></div>
    {composer ? <FeedComposer initialKind={composer} author={author} onClose={() => setComposer(null)} onSaved={created} /> : null}
  </div>;
}
