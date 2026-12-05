"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Check, Clock, Flag, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { adaptAnonymousIntroductionResult } from "./data-adapters";
import { ResourceDialog } from "./resource-dialog";
import type { AnonymousIntroductionSummary, AnonymousIntroductionStatus, RelationshipType } from "./types";
import { Button, EmptyState, Tag } from "./ui";

const relationshipLabels: Record<RelationshipType, string> = {
  FRIENDSHIP: "Friendship", MENTORSHIP: "Mentorship", ENTREPRENEURSHIP: "Entrepreneurship", JOB: "Job",
  COLLABORATION: "Collaboration", LEARNING: "Learning", LOCAL_ACTIVITY: "Local activity", TRAVEL: "Travel", NETWORKING: "Networking",
};
const statusLabels: Record<AnonymousIntroductionStatus, string> = {
  PENDING: "Waiting", ACCEPTED: "Accepted", DECLINED: "Declined", EXPIRED: "Expired", ENDED: "Ended", REVEALED: "Revealed",
};

type RequestAction = "accept" | "decline" | "block";

export function AnonymousRequestsPanel({
  introductions,
  loading,
  error,
  revision,
  initialRequestId = "",
  onRetry,
  onResolve,
}: {
  introductions: AnonymousIntroductionSummary[];
  loading: boolean;
  error: string;
  revision: number;
  initialRequestId?: string;
  onRetry: () => void;
  onResolve: (id: string, next: AnonymousIntroductionSummary | null) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [blockTarget, setBlockTarget] = useState<AnonymousIntroductionSummary | null>(null);
  const actionLocks = useRef(new Set<string>());
  const mounted = useRef(true);
  const latestInbox = useRef({ revision, introductions, loading, error, initialRequestId });
  useLayoutEffect(() => {
    latestInbox.current = { revision, introductions, loading, error, initialRequestId };
  }, [revision, introductions, loading, error, initialRequestId]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function mutate(introduction: AnonymousIntroductionSummary, action: RequestAction) {
    if (actionLocks.current.has(introduction.id)) return;
    actionLocks.current.add(introduction.id);
    const operationRevision = latestInbox.current.revision;
    const operationRequestId = latestInbox.current.initialRequestId;
    setBusy(`${introduction.id}:${action}`);
    setActionErrors((current) => ({ ...current, [introduction.id]: "" }));
    try {
      const payload = await apiRequest<unknown>(`/api/anonymous-introductions/${encodeURIComponent(introduction.id)}/${action}`, {
        method: "POST",
        ...(action === "block" ? { body: JSON.stringify({ reason: "Blocked from the anonymous request safety control" }) } : {}),
      });
      const result = adaptAnonymousIntroductionResult(payload);
      const valid = result?.id === introduction.id && (
        (action === "accept" && (result.status === "ACCEPTED" || result.status === "REVEALED") && Boolean(result.conversationId))
        || (action === "decline" && result.status === "DECLINED")
        || (action === "block" && result.status === "BLOCKED")
      );
      if (!valid) throw new Error("The server returned an unexpected response. Nothing was changed in this inbox.");
      const inbox = latestInbox.current;
      if (!mounted.current || inbox.initialRequestId !== operationRequestId || inbox.loading || inbox.error) return;
      let currentIntroduction = introduction;
      if (operationRevision !== inbox.revision) {
        const refreshed = inbox.introductions.find((item) => item.id === introduction.id);
        if (!refreshed) return;
        // SSE can publish the committed acceptance before its POST response
        // arrives. A list refresh is not itself a newer conflicting mutation.
        // Reconcile matching live state, while preserving removal/terminal truth.
        if (action === "accept" && !(refreshed.status === "PENDING"
          || ((refreshed.status === "ACCEPTED" || refreshed.status === "REVEALED") && refreshed.conversationId === result.conversationId))) return;
        if (action === "decline" && refreshed.status !== "PENDING" && refreshed.status !== "DECLINED") return;
        currentIntroduction = refreshed;
      }
      if (action === "accept") {
        const next = { ...currentIntroduction, status: currentIntroduction.status === "REVEALED" ? "REVEALED" as const : result.status as "ACCEPTED" | "REVEALED", conversationId: result.conversationId };
        onResolve(introduction.id, next);
        router.push(`/messages?conversation=${encodeURIComponent(result.conversationId!)}`);
      } else {
        onResolve(introduction.id, null);
      }
      if (action === "block") setBlockTarget(null);
    } catch (requestError: unknown) {
      const inbox = latestInbox.current;
      if (!mounted.current || inbox.initialRequestId !== operationRequestId || inbox.loading || inbox.error) return;
      if (operationRevision !== inbox.revision && !inbox.introductions.some((item) => item.id === introduction.id && item.status === "PENDING")) return;
      const fallback = action === "accept" ? "This anonymous request could not be accepted."
        : action === "decline" ? "This anonymous request could not be declined."
          : "This anonymous request could not be blocked.";
      const message = requestError instanceof NexusApiError
        ? requestError.message
        : requestError instanceof Error && requestError.message.startsWith("The server returned an unexpected response.")
          ? requestError.message
          : fallback;
      setActionErrors((current) => ({ ...current, [introduction.id]: message }));
    } finally {
      actionLocks.current.delete(introduction.id);
      if (mounted.current) setBusy((current) => current.startsWith(`${introduction.id}:`) ? "" : current);
    }
  }

  if (loading) return <div className="anonymous-request-state"><LoaderCircle className="spin" size={18} /> Loading anonymous requests…</div>;
  if (error) return <EmptyState title="Anonymous requests are temporarily unavailable." description={error} action={<Button onClick={onRetry}>Try again</Button>} />;

  // Declining dismisses a received request. The service retains neutral
  // terminal history for both parties, so later stream refreshes must not put
  // the declined request back into the recipient's inbox.
  const received = introductions.filter((item) => item.direction === "RECEIVED" && item.status !== "DECLINED");
  const sent = introductions.filter((item) => item.direction === "SENT");
  if (!received.length && !sent.length) return <EmptyState title="No anonymous requests yet." description="Eligible matches can invite a bounded first conversation without exposing either identity." />;

  function card(introduction: AnonymousIntroductionSummary, direction: "RECEIVED" | "SENT") {
    const pending = direction === "RECEIVED" && introduction.status === "PENDING";
    const expiresAt = new Date(introduction.requestExpiresAt);
    const highlighted = initialRequestId === introduction.id;
    return <article className={`anonymous-request-card${highlighted ? " highlighted" : ""}`} key={introduction.id}>
      <header><span><ShieldCheck size={16} /><strong>{direction === "RECEIVED" ? "Anonymous member" : "Anonymous request"}</strong></span><Tag tone={introduction.status === "ACCEPTED" || introduction.status === "REVEALED" ? "green" : "neutral"}>{statusLabels[introduction.status]}</Tag></header>
      <dl><div><dt>Purpose</dt><dd>{relationshipLabels[introduction.relationshipType]}</dd></div><div><dt>Window</dt><dd>{introduction.durationMinutes} minutes after acceptance</dd></div></dl>
      <p>{introduction.sharedContext}</p>
      <small><Clock size={13} /> Request expires {Number.isNaN(expiresAt.getTime()) ? "at an unavailable time" : expiresAt.toLocaleString()}</small>
      {actionErrors[introduction.id] ? <div className="form-notice error" role="alert">{actionErrors[introduction.id]}</div> : null}
      {pending ? <footer>
        <Button size="sm" onClick={() => void mutate(introduction, "accept")} disabled={Boolean(busy)} aria-label="Accept anonymous request">{busy === `${introduction.id}:accept` ? "Accepting…" : <><Check size={14} /> Accept</>}</Button>
        <Button size="sm" variant="quiet" onClick={() => void mutate(introduction, "decline")} disabled={Boolean(busy)} aria-label="Decline anonymous request">{busy === `${introduction.id}:decline` ? "Declining…" : <><X size={14} /> Decline</>}</Button>
        <Link className="button button-quiet button-sm" aria-label="Report anonymous request" href={`/report?anonymousIntroduction=${encodeURIComponent(introduction.id)}`}><Flag size={14} /> Report</Link>
        <Button size="sm" variant="danger" onClick={() => setBlockTarget(introduction)} disabled={Boolean(busy)} aria-label="Block anonymous request"><Ban size={14} /> Block</Button>
      </footer> : introduction.conversationId && (introduction.status === "ACCEPTED" || introduction.status === "REVEALED") ? <footer><Link className="button button-secondary button-sm" aria-label="Open anonymous conversation" href={`/messages?conversation=${encodeURIComponent(introduction.conversationId)}`}>Open conversation</Link></footer> : null}
    </article>;
  }

  return <div className="anonymous-request-inbox">
    {received.length ? <section><header><div><strong>Received</strong><small>Identity stays hidden until mutual reveal.</small></div></header><div className="anonymous-request-grid">{received.map((item) => card(item, "RECEIVED"))}</div></section> : null}
    {sent.length ? <section><header><div><strong>Sent</strong><small>Neutral status only. Recipient identity is never shown here.</small></div></header><div className="anonymous-request-grid">{sent.map((item) => card(item, "SENT"))}</div></section> : null}
    {blockTarget ? <ResourceDialog title="Block anonymous request?" description="This ends the request and prevents this anonymous pair from being matched again." onClose={() => { if (!actionLocks.current.has(blockTarget.id)) setBlockTarget(null); }} busy={busy === `${blockTarget.id}:block`}><div className="resource-form"><p>No identity is needed to block this request. Reporting remains a separate action.</p><footer><Button variant="quiet" onClick={() => setBlockTarget(null)} disabled={Boolean(busy)}>Cancel</Button><Button variant="danger" onClick={() => void mutate(blockTarget, "block")} disabled={Boolean(busy)} aria-label="Confirm block">{busy ? "Blocking…" : "Confirm block"}</Button></footer></div></ResourceDialog> : null}
  </div>;
}
