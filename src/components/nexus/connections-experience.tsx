"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Check, ChevronDown, Clock3, Flag, MessageCircle, RefreshCw, Search, ShieldCheck, UserPlus, Users, X } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { adaptAcceptedConnection, adaptConnections } from "./data-adapters";
import { ConnectionFeedbackDialog } from "./connection-feedback-dialog";
import { ResourceDialog } from "./resource-dialog";
import { Avatar } from "./ui";
import type { ConnectedRow, ConnectionRow, FeedbackRating, ViewerConnectionFeedback } from "./types";
import styles from "./connections.module.css";

type Tab = "network" | "received" | "sent";
type Sort = "recent" | "name" | "oldest";
type Confirmation = { kind: "decline" | "withdraw" | "block"; row: ConnectionRow } | { kind: "remove"; row: ConnectedRow };
const tabs = [{ key: "network", label: "My network", kind: "connected" }, { key: "received", label: "Received", kind: "incoming" }, { key: "sent", label: "Sent", kind: "outgoing" }] as const;
const feedbackLabels: Record<FeedbackRating, string> = { EXTREMELY_USEFUL: "Extremely useful", USEFUL: "Useful", NEUTRAL: "Neutral", NOT_USEFUL: "Not useful", BAD_MATCH: "Bad match" };
const relationshipLabels = { FRIENDSHIP: "Friendship", MENTORSHIP: "Mentorship", ENTREPRENEURSHIP: "Entrepreneurship", JOB: "Career", COLLABORATION: "Collaboration", LEARNING: "Learning", LOCAL_ACTIVITY: "Local activities", TRAVEL: "Travel", NETWORKING: "Networking" };
const pageSize = 12;
function date(value: string) { return new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value)); }
function object(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function rowKey(row: ConnectionRow) { return `${row.kind}:${row.id}`; }
function rowDate(row: ConnectionRow) { return row.kind === "connected" ? row.connectedAt : row.createdAt; }
class ConnectionResponseError extends Error {}

function PersonAvatar({ row }: { row: ConnectionRow }) {
  const [failed, setFailed] = useState<string>();
  return <Avatar initials={row.initials} name={row.name} size="md" src={failed === row.avatarUrl ? undefined : row.avatarUrl} onPhotoError={() => setFailed(row.avatarUrl)} />;
}

export function ConnectionsExperience() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabQuery = searchParams.get("tab");
  const requestQuery = searchParams.get("request");
  const requestedTab = tabs.find(({ key }) => key === tabQuery)?.key;
  const [localTab, setLocalTab] = useState<Tab | null>(null);
  const [rows, setRows] = useState<ConnectionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [visible, setVisible] = useState(pageSize);
  const [busy, setBusy] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [details, setDetails] = useState<ConnectionRow | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [feedback, setFeedback] = useState<ConnectedRow | null>(null);
  const mounted = useRef(false);
  const read = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const explicitTab = requestedTab ?? localTab;
  const activeTab = explicitTab ?? (requestQuery || rows.some((row) => row.kind === "incoming") ? "received" : "network");
  const disabled = loading || busy !== null || needsRefresh || Boolean(loadError);

  const load = useCallback(async () => {
    if (mutation.current) return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    try {
      const parsed = adaptConnections(await apiRequest<unknown>("/api/connections", { signal: controller.signal }));
      if (!parsed) throw new ConnectionResponseError("The server returned an unexpected connection response.");
      if (!mounted.current || controller.signal.aborted) return;
      setRows(parsed); setNeedsRefresh(false);
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      setRows([]);
      setLoadError(cause instanceof ConnectionResponseError || cause instanceof NexusApiError ? cause.message : "Connections could not be loaded.");
    } finally {
      if (read.current === controller) read.current = null;
      if (mounted.current && !controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; mounted.current = false; read.current?.abort(); mutation.current?.abort(); mutation.current = null; };
  }, [load]);

  function refresh() {
    if (mutation.current) return;
    setLoading(true); setLoadError(""); setError(""); setDetails(null); setConfirmation(null); setFeedback(null);
    void load();
  }

  function chooseTab(tab: Tab) {
    if (busy) return;
    setLocalTab(tab); setQuery(""); setVisible(pageSize);
    router.replace(`/connections?tab=${tab}`, { scroll: false });
  }
  function failMutation(cause: unknown) {
    setError(cause instanceof ConnectionResponseError || cause instanceof NexusApiError ? cause.message : "That change could not be confirmed. Refresh connections before trying again.");
    setNeedsRefresh(true); setConfirmation(null); setDetails(null);
    if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) { setRows([]); setFeedback(null); }
  }
  async function act(kind: "accept" | "decline" | "withdraw" | "block" | "remove", row: ConnectionRow) {
    if (mutation.current || read.current || disabled || !rows.some((item) => rowKey(item) === rowKey(row))) return;
    if ((kind === "accept" || kind === "decline") && row.kind !== "incoming") return;
    if (kind === "withdraw" && row.kind !== "outgoing") return;
    if (kind === "remove" && (row.kind !== "connected" || !rows.some((item) => item.kind === "connected" && item.id === row.id && item.connectedAt === row.connectedAt))) return;
    const controller = new AbortController(); mutation.current = controller;
    setBusy(`${kind}:${row.id}`); setError(""); setNotice("");
    try {
      const endpoint = kind === "block" ? "/api/blocks" : kind === "remove" ? `/api/connections/${encodeURIComponent(row.id)}/remove` : `/api/connections/requests/${encodeURIComponent(row.id)}/${kind}`;
      const body = kind === "block" ? { userId: row.personId } : kind === "remove" && row.kind === "connected" ? { connectedAt: row.connectedAt } : {};
      const payload = await apiRequest<unknown>(endpoint, { method: "POST", body: JSON.stringify(body), signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (kind === "accept") {
        const accepted = adaptAcceptedConnection(payload);
        if (!accepted || accepted.personId !== row.personId || accepted.relationshipType !== row.relationshipType) throw new ConnectionResponseError("The connection could not be confirmed. Refresh to check its current status.");
        setRows((current) => [...current.filter((item) => item.personId !== row.personId), accepted]);
        setLocalTab("network");
        setQuery(""); setVisible(pageSize); router.replace("/connections?tab=network", { scroll: false });
        setNotice(`You and ${accepted.name} are now connected.`);
      } else {
        const result = object(payload);
        if (kind === "block") {
          const block = object(result?.block);
          if (!block || typeof block.id !== "string" || !block.id || block.blockedId !== row.personId) throw new ConnectionResponseError("The block could not be confirmed. Refresh to check its current status.");
          setRows((current) => current.filter((item) => item.personId !== row.personId));
          setNotice(`${row.name} is blocked. They can no longer message or connect with you.`);
        } else if (kind === "remove") {
          if (result?.removed !== true || result.connectionId !== row.id) throw new ConnectionResponseError("The removal could not be confirmed. Refresh to check the current connection before trying again.");
          setRows((current) => current.filter((item) => rowKey(item) !== rowKey(row)));
          setFeedback(null);
          setNotice(`Your connection with ${row.name} was removed. Reconnecting requires a new accepted request. They have not been blocked.`);
        } else {
          if (result?.[kind === "decline" ? "declined" : "withdrawn"] !== true) throw new ConnectionResponseError("The request change could not be confirmed. Refresh to check its current status.");
          setRows((current) => current.filter((item) => rowKey(item) !== rowKey(row)));
          setNotice(kind === "decline" ? `Declined the request from ${row.name}.` : `Withdrew your request to ${row.name}.`);
        }
      }
      setConfirmation(null); setDetails(null);
    } catch (cause) { if (mounted.current && !controller.signal.aborted) failMutation(cause); }
    finally { if (mutation.current === controller) mutation.current = null; if (mounted.current && !controller.signal.aborted) setBusy(null); }
  }
  function saveFeedback(connectionId: string, value: ViewerConnectionFeedback) {
    if (mounted.current) setRows((current) => current.map((row) => row.kind === "connected" && row.id === connectionId ? { ...row, viewerFeedback: value } : row));
  }
  function confirmRemoval(row: ConnectedRow) {
    if (disabled || mutation.current) return;
    setDetails(null); setConfirmation({ kind: "remove", row });
  }
  const needle = query.trim().toLocaleLowerCase("en");
  const group = tabs.find(({ key }) => key === activeTab)!;
  const filtered = rows.filter((row) => row.kind === group.kind && (!needle || [row.name, row.headline, row.location ?? "", relationshipLabels[row.relationshipType]].some((value) => value.toLocaleLowerCase("en").includes(needle)))).sort((a, b) => sort === "name" ? a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id) : (sort === "oldest" ? 1 : -1) * (Date.parse(rowDate(a)) - Date.parse(rowDate(b))) || a.id.localeCompare(b.id));
  const shown = filtered.slice(0, visible);

  return <div className={styles.root}>
    <header className={styles.heading}><div><h1>Connections.</h1><p>Keep the right people close. Make your next conversation count.</p></div><Link href="/discover" className={styles.primary}><UserPlus size={16} aria-hidden="true" /> Find people</Link></header>
    {notice ? <div className={styles.notice} role="status"><Check size={16} aria-hidden="true" /><span>{notice}</span><button type="button" aria-label="Dismiss confirmation" onClick={() => setNotice("")}><X size={16} /></button></div> : null}
    {error ? <div className={styles.error} role="alert"><span>{error}</span><button type="button" className={styles.secondary} disabled={busy !== null || loading} onClick={refresh}>Refresh connections</button></div> : null}
    <section className={styles.workspace} aria-label="Your connections">
      <nav className={styles.tabs} aria-label="Connection sections" data-horizontal-scroll>
        {tabs.map((tab) => <button type="button" key={tab.key} aria-current={activeTab === tab.key ? "page" : undefined} disabled={busy !== null} onClick={() => chooseTab(tab.key)}>{tab.label}<span aria-label={`${rows.filter((row) => row.kind === tab.kind).length} ${tab.label.toLowerCase()}`}>{loading || loadError ? "—" : rows.filter((row) => row.kind === tab.kind).length}</span></button>)}
      </nav>
      <div className={styles.toolbar}><label className={styles.search}><Search size={16} aria-hidden="true" /><input type="search" value={query} maxLength={120} aria-label="Search connections" placeholder="Search by name, headline or location" onChange={(event) => { setQuery(event.target.value); setVisible(pageSize); }} disabled={loading || Boolean(loadError)} /></label><label className={styles.sort}><span>Sort by</span><select aria-label="Sort connections" value={sort} onChange={(event) => { setSort(event.target.value as Sort); setVisible(pageSize); }}><option value="recent">Most recent</option><option value="name">Name A–Z</option><option value="oldest">Oldest first</option></select></label><button type="button" className={styles.iconButton} aria-label="Refresh connections" title="Refresh connections" disabled={loading || busy !== null} onClick={refresh}><RefreshCw size={16} aria-hidden="true" /></button></div>
      {loading ? <div className={styles.state} role="status"><RefreshCw size={22} aria-hidden="true" /><h2>Loading your connections…</h2><p>Checking your current relationships and requests.</p></div> : loadError ? <div className={styles.state}><Users size={24} aria-hidden="true" /><h2>Connections are temporarily unavailable.</h2><p role="alert">{loadError}</p><button type="button" className={styles.primary} onClick={refresh}>Try again</button></div> : <>
        <div className={styles.listSummary}><h2>{group.label}</h2><span>{filtered.length} {activeTab === "network" ? "connection" : "request"}{filtered.length === 1 ? "" : "s"}{needle ? " matching your search" : ""}</span></div>
        {requestQuery && activeTab === "received" && !rows.some((row) => row.kind === "incoming" && row.id === requestQuery) ? <p className={styles.contextNote}>That invitation may have been handled or is no longer available.</p> : null}
        {shown.length ? <div className={`connections-list ${styles.list}`}>{shown.map((row) => <article className={styles.row} key={rowKey(row)} aria-label={`${row.name}, ${row.kind === "connected" ? "connection" : row.kind === "incoming" ? "received request" : "sent request"}`}>
          <Link className={styles.avatarLink} href={`/profile/${encodeURIComponent(row.personId)}`} aria-label={`View ${row.name}'s profile`}><PersonAvatar row={row} /></Link>
          <div className={styles.person}><Link className={styles.name} href={`/profile/${encodeURIComponent(row.personId)}`}>{row.name}</Link><p className={styles.headline}>{row.headline}</p><p className={styles.meta}>{relationshipLabels[row.relationshipType]}{row.location ? ` · ${row.location}` : ""} · {row.kind === "connected" ? "Connected" : "Sent"} {date(rowDate(row))}</p>
            {row.kind !== "connected" ? <p className={styles.reason}>{row.reason}</p> : row.viewerFeedback ? <p className={styles.feedbackSummary}>Your private feedback: {feedbackLabels[row.viewerFeedback.rating]}</p> : null}
            <div className={styles.rowLinks}><button type="button" onClick={() => setDetails(row)} disabled={disabled} aria-label={`View details for ${row.name}`}>View details</button>{row.kind === "connected" ? <><button type="button" disabled={disabled} onClick={() => setFeedback(row)} aria-label={`${row.viewerFeedback ? "Edit" : "Share"} private feedback for ${row.name}`}>{row.viewerFeedback ? "Edit feedback" : "Share feedback"}</button><button type="button" className={styles.removeLink} disabled={disabled} onClick={() => confirmRemoval(row)} aria-label={`Remove connection with ${row.name}`}>Remove connection</button></> : null}</div>
          </div>
          <div className={styles.actions}>{row.kind === "incoming" ? <><button type="button" className={styles.primary} disabled={disabled} onClick={() => void act("accept", row)}>{busy === `accept:${row.id}` ? "Accepting…" : "Accept"}</button><button type="button" className={styles.secondary} disabled={disabled} onClick={() => setConfirmation({ kind: "decline", row })}>Decline</button></> : row.kind === "connected" ? row.conversationId ? <Link href={`/messages/${encodeURIComponent(row.conversationId)}`} className={styles.secondary}><MessageCircle size={15} aria-hidden="true" /> Message</Link> : <span className={styles.pending}>Conversation unavailable</span> : <><span className={styles.pending}><Clock3 size={13} aria-hidden="true" /> Awaiting response</span><button type="button" className={styles.secondary} disabled={disabled} onClick={() => setConfirmation({ kind: "withdraw", row })}>Withdraw</button></>}</div>
        </article>)}</div> : <div className={styles.state}><Users size={24} aria-hidden="true" /><h2>{needle ? "No matching people." : activeTab === "received" ? "You’re all caught up." : activeTab === "sent" ? "No pending invitations." : "Your network starts here."}</h2><p>{needle ? "Try another name, headline, location or relationship type." : activeTab === "received" ? "New invitations will appear here with a reason to connect." : activeTab === "sent" ? "When you invite someone, you can track their response here." : "Meet someone with complementary skills and a shared reason to connect."}</p>{needle ? <button type="button" className={styles.secondary} onClick={() => setQuery("")}>Clear search</button> : <Link href="/discover" className={styles.secondary}>Discover people <ArrowRight size={14} aria-hidden="true" /></Link>}</div>}
        {shown.length ? <footer className={styles.listFooter}><span>Showing {shown.length} of {filtered.length}</span>{shown.length < filtered.length ? <button type="button" className={styles.secondary} onClick={() => setVisible((count) => count + pageSize)}>Show more <ChevronDown size={14} aria-hidden="true" /></button> : null}</footer> : null}
      </>}
    </section>
    <footer className={styles.help}><ShieldCheck size={16} aria-hidden="true" /><p>Your network is based on mutual consent. <Link href="/messages">Anonymous introductions</Link> stay separate until identities are mutually revealed.</p><Link href="/settings?tab=privacy">Privacy settings</Link></footer>
    {details ? <ResourceDialog title={`Connection details for ${details.name}`} description="Only profile information shared with you appears here." onClose={() => setDetails(null)}><div className={styles.dialogContent}><div className={styles.detailIdentity}><PersonAvatar row={details} /><div><strong>{details.name}</strong><p>{details.headline}</p><Link href={`/profile/${encodeURIComponent(details.personId)}`}>View profile <ArrowRight size={13} aria-hidden="true" /></Link></div></div><dl className={styles.context}><div><dt>Connection purpose</dt><dd>{relationshipLabels[details.relationshipType]}</dd></div><div><dt>{details.kind === "connected" ? "Connected" : "Invitation sent"}</dt><dd>{date(rowDate(details))} · UTC</dd></div>{details.kind === "connected" ? <><div><dt>Introduction</dt><dd>{details.introduction ?? "No introduction has been shared."}</dd></div>{details.conversationLastMessageAt ? <div><dt>Last conversation activity</dt><dd>{date(details.conversationLastMessageAt)} · UTC</dd></div> : null}</> : <><div><dt>Why connect</dt><dd>{details.reason}</dd></div>{details.commonGround ? <div><dt>Common ground</dt><dd>{details.commonGround}</dd></div> : null}{details.message ? <div><dt>Personal note</dt><dd>{details.message}</dd></div> : null}</>}</dl>{details.kind === "connected" && details.conversationId ? <Link className={styles.secondary} href={`/messages/${encodeURIComponent(details.conversationId)}`}>Open conversation <ArrowRight size={14} aria-hidden="true" /></Link> : null}<div className={styles.safetyActions}>{details.kind === "connected" ? <button type="button" disabled={disabled} onClick={() => { if (details.kind === "connected") confirmRemoval(details); }}>Remove connection</button> : null}<Link href={`/report?user=${encodeURIComponent(details.personId)}`}><Flag size={14} aria-hidden="true" /> Report privately</Link><button type="button" onClick={() => { setConfirmation({ kind: "block", row: details }); setDetails(null); }}>Block this person</button></div></div></ResourceDialog> : null}
    {confirmation ? <ResourceDialog
      title={confirmation.kind === "remove" ? "Remove connection?" : confirmation.kind === "block" ? `Block ${confirmation.row.name}?` : confirmation.kind === "withdraw" ? "Withdraw invitation?" : "Decline invitation?"}
      description={confirmation.kind === "remove" ? `You and ${confirmation.row.name} will leave each other’s connections. Your direct chat will close. Messages are retained, not deleted.` : confirmation.kind === "block" ? "This ends your connection and prevents messages and future requests. Unblocking later will not restore the relationship." : confirmation.kind === "withdraw" ? `Your pending invitation to ${confirmation.row.name} will be cancelled. No conversation will be created.` : `You will not be connected to ${confirmation.row.name}. This invitation cannot be accepted after you decline it.`}
      busy={busy !== null} onClose={() => { if (!mutation.current) setConfirmation(null); }}>
      <div className={styles.dialogContent}><p>{confirmation.kind === "remove" ? "Reconnecting requires a new request accepted by both sides. This does not block them." : "You’re in control of who you connect with."}</p><div className={styles.dialogActions}>
        <button type="button" className={styles.secondary} disabled={busy !== null} onClick={() => setConfirmation(null)}>Keep {confirmation.kind === "block" || confirmation.kind === "remove" ? "connection" : "invitation"}</button>
        <button type="button" className={styles.danger} disabled={busy !== null || needsRefresh} onClick={() => void act(confirmation.kind, confirmation.row)}>{busy ? "Updating…" : confirmation.kind === "remove" ? "Remove connection" : confirmation.kind === "block" ? "Block person" : confirmation.kind === "withdraw" ? "Withdraw invitation" : "Decline invitation"}</button>
      </div></div>
    </ResourceDialog> : null}
    {feedback ? <ConnectionFeedbackDialog connectionId={feedback.id} personName={feedback.name} feedback={feedback.viewerFeedback} onClose={() => setFeedback(null)} onSaved={(value) => saveFeedback(feedback.id, value)} /> : null}
  </div>;
}
