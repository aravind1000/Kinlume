"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Ban, BarChart3, CheckCircle2, CircleGauge, Database, Flag, Search, ShieldCheck, Sparkles, UserCheck, UsersRound } from "lucide-react";
import { AdminStepUpDialog } from "./admin-step-up-dialog";
import { AdminOperations } from "./admin-operations";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Avatar, Button, EmptyState, LoadingState, PageHeader, Tag } from "./ui";
import styles from "./admin-dashboard.module.css";

type Metrics = {
  users: { total: number; newRegistrations: number; onboardingCompletionRate: number; dau: number; wau: number; mau: number };
  matching: { generated: number; accepted: number; acceptanceRate: number; activeConnections: number };
  engagement: { messages: number; opportunities: number; applications: number; circles: number; eventRsvps: number };
  referrals: { registered: number; onboarded: number; activated: number; rewarded: number; activationRate: number | null };
  safety: { openReports: number };
};

type EffectiveAction = { id: string; type: string };
type AdminUser = {
  id: string; name: string; initials: string; headline: string | null; role: string; status: string; plan: string;
  onboarding: boolean; reports: number; createdAt: string; effectiveAccountAction: EffectiveAction | null;
};
type AdminReport = {
  id: string; targetType: string; reason: string; status: string; subjectName: string; headline: string | null;
  createdAt: string; effectiveAction: EffectiveAction | null;
};
type ReviewCase = { caseId: string; subjectType: string; surface: string | null; trigger: string; status: string; claimed: boolean; claimedByYou: boolean; createdAt: string };
type AppealCase = { caseId: string; receipt: string; actionCategory: string; reason: string; status: string; claimed: boolean; submittedAt: string };
type StorageDeadLetter = { id: string; purpose: "PROFILE_AVATAR" | "MESSAGE_IMAGE" | "MESSAGE_FILE"; attemptCount: number; lastErrorCode: string | null; updatedAt: string };
type UserAction = "SUSPEND" | "BAN" | "RESTORE" | "FLAG" | "WARN";
type ReportDecision = "REVIEWING" | "RESOLVED" | "DISMISSED";
type DialogTarget = { kind: "user"; user: AdminUser; action: UserAction } | { kind: "report"; report: AdminReport; status: ReportDecision };
type AdminTab = "overview" | "users" | "reports" | "reviews" | "appeals" | "operations";
type StepUpRequest = { run: () => Promise<void>; scope: "MODERATION_WRITE" | "DEAD_LETTER_RETRY" };

function record(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null ? value as Record<string, unknown> : null; }
function number(value: unknown): number { return typeof value === "number" && Number.isFinite(value) ? value : 0; }
function text(value: unknown, fallback = ""): string { return typeof value === "string" ? value : fallback; }
function dateLabel(value: unknown): string { return typeof value === "string" ? new Date(value).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" }) : ""; }

function parseMetrics(payload: unknown): Metrics | null {
  const root = record(payload); const users = record(root?.users); const matching = record(root?.matching); const engagement = record(root?.engagement); const referrals = record(root?.referrals); const safety = record(root?.safety);
  if (!users || !matching || !engagement || !referrals || !safety) return null;
  if (![referrals.registered, referrals.onboarded, referrals.activated, referrals.rewarded].every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0) || (referrals.activationRate !== null && (typeof referrals.activationRate !== "number" || !Number.isFinite(referrals.activationRate)))) return null;
  return {
    users: { total: number(users.total), newRegistrations: number(users.newRegistrations), onboardingCompletionRate: number(users.onboardingCompletionRate), dau: number(users.dau), wau: number(users.wau), mau: number(users.mau) },
    matching: { generated: number(matching.generated), accepted: number(matching.accepted), acceptanceRate: number(matching.acceptanceRate), activeConnections: number(matching.activeConnections) },
    engagement: { messages: number(engagement.messages), opportunities: number(engagement.opportunities), applications: number(engagement.applications), circles: number(engagement.circles), eventRsvps: number(engagement.eventRsvps) },
    referrals: { registered: referrals.registered as number, onboarded: referrals.onboarded as number, activated: referrals.activated as number, rewarded: referrals.rewarded as number, activationRate: referrals.activationRate as number | null },
    safety: { openReports: number(safety.openReports) },
  };
}

function parseAction(value: unknown): EffectiveAction | null {
  const item = record(value);
  return item && typeof item.id === "string" && typeof item.type === "string" ? { id: item.id, type: item.type } : null;
}

function parseUsers(payload: unknown): AdminUser[] {
  const root = record(payload); if (!Array.isArray(root?.users)) return [];
  return root.users.flatMap((item) => {
    const value = record(item);
    if (!value || typeof value.id !== "string" || typeof value.displayName !== "string" || typeof value.initials !== "string") return [];
    return [{
      id: value.id, name: value.displayName, initials: value.initials, headline: typeof value.headline === "string" ? value.headline : null,
      role: text(value.role, "USER"), status: text(value.status, "ACTIVE"), plan: text(value.planCode, "FREE"), onboarding: value.onboardingCompleted === true,
      reports: number(value.reportCount), createdAt: dateLabel(value.createdAt), effectiveAccountAction: parseAction(value.effectiveAccountAction),
    }];
  });
}

function parseReports(payload: unknown): AdminReport[] {
  const root = record(payload); if (!Array.isArray(root?.reports)) return [];
  return root.reports.flatMap((item) => {
    const value = record(item); if (!value || typeof value.id !== "string") return [];
    const subject = record(value.subject);
    return [{
      id: value.id, targetType: text(value.targetType, "CONTENT"), reason: text(value.reason, "OTHER"), status: text(value.status, "OPEN"),
      subjectName: text(subject?.displayName, "Reported content"), headline: typeof subject?.headline === "string" ? subject.headline : null,
      createdAt: dateLabel(value.createdAt), effectiveAction: parseAction(value.effectiveAction),
    }];
  });
}

function parseReviews(payload: unknown): ReviewCase[] {
  const root = record(payload); if (!Array.isArray(root?.reviews)) return [];
  return root.reviews.flatMap((item) => {
    const value = record(item); if (!value || typeof value.caseId !== "string") return [];
    return [{ caseId: value.caseId, subjectType: text(value.subjectType, "CONTENT"), surface: typeof value.surface === "string" ? value.surface : null, trigger: text(value.trigger, "UNKNOWN"), status: text(value.status, "OPEN"), claimed: value.claimed === true, claimedByYou: value.claimedByYou === true, createdAt: dateLabel(value.createdAt) }];
  });
}

function parseAppeals(payload: unknown): AppealCase[] {
  const root = record(payload); if (!Array.isArray(root?.appeals)) return [];
  return root.appeals.flatMap((item) => {
    const value = record(item); if (!value || typeof value.caseId !== "string" || typeof value.receipt !== "string") return [];
    return [{ caseId: value.caseId, receipt: value.receipt, actionCategory: text(value.actionCategory, "ACTION"), reason: text(value.reason), status: text(value.status, "OPEN"), claimed: value.claimed === true, submittedAt: dateLabel(value.submittedAt) }];
  });
}

function parseStorageDeadLetters(payload: unknown): StorageDeadLetter[] {
  const root = record(payload); if (!Array.isArray(root?.deadLetters)) return [];
  return root.deadLetters.flatMap((item) => {
    const value = record(item);
    if (
      !value || typeof value.id !== "string"
      || !["PROFILE_AVATAR", "MESSAGE_IMAGE", "MESSAGE_FILE"].includes(String(value.purpose))
      || typeof value.attemptCount !== "number" || !Number.isSafeInteger(value.attemptCount) || value.attemptCount < 0
      || (value.lastErrorCode !== null && typeof value.lastErrorCode !== "string")
      || typeof value.updatedAt !== "string"
    ) return [];
    return [{
      id: value.id,
      purpose: value.purpose as StorageDeadLetter["purpose"],
      attemptCount: value.attemptCount,
      lastErrorCode: value.lastErrorCode as string | null,
      updatedAt: dateLabel(value.updatedAt),
    }];
  });
}

function currentUserId(payload: unknown): string | null { const user = record(record(payload)?.user); return typeof user?.id === "string" ? user.id : null; }

function ActionDialog({ target, onClose, onComplete, onStepUpRequired }: {
  target: DialogTarget;
  onClose: () => void;
  onComplete: (message: string) => void;
  onStepUpRequired: (retry: () => Promise<void>) => void;
}) {
  const [reason, setReason] = useState("");
  const [moderationAction, setModerationAction] = useState<"" | UserAction | "REMOVE_CONTENT">("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const label = target.kind === "user" ? `${target.action.toLowerCase()} ${target.user.name}` : `${target.status.toLowerCase()} report`;

  async function perform(): Promise<void> {
    setSubmitting(true); setError("");
    try {
      if (target.kind === "user") {
        const reversesActionId = target.action === "RESTORE" ? target.user.effectiveAccountAction?.id : undefined;
        await apiRequest(`/api/admin/users/${encodeURIComponent(target.user.id)}`, { method: "PATCH", body: JSON.stringify({ action: target.action, reason: reason.trim(), reversesActionId }) });
        onComplete(`${target.action.toLowerCase()} action recorded for ${target.user.name}.`);
      } else {
        const reversesActionId = moderationAction === "RESTORE" ? target.report.effectiveAction?.id : undefined;
        await apiRequest(`/api/admin/reports/${encodeURIComponent(target.report.id)}`, { method: "PATCH", body: JSON.stringify({ status: target.status, reason: reason.trim(), action: moderationAction || undefined, reversesActionId }) });
        onComplete(`Report marked ${target.status.toLowerCase()}.`);
      }
    } catch (requestError) {
      if (requestError instanceof NexusApiError && requestError.code === "ADMIN_REAUTHENTICATION_REQUIRED") {
        setSubmitting(false);
        onStepUpRequired(perform);
        return;
      }
      setError(requestError instanceof NexusApiError ? requestError.message : "The moderation action could not be completed.");
      setSubmitting(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reason.trim().length < 5) return;
    if (target.kind === "user" && target.action === "RESTORE" && !target.user.effectiveAccountAction) { setError("No active account restriction is available for exact restoration."); return; }
    if (target.kind === "report" && moderationAction === "RESTORE" && !target.report.effectiveAction) { setError("No active report action is available for exact restoration."); return; }
    if (target.kind === "user" && ["BAN", "SUSPEND"].includes(target.action) && !window.confirm(`${target.action === "BAN" ? "Ban" : "Suspend"} ${target.user.name}? This revokes active sessions.`)) return;
    void perform();
  }

  return <ResourceDialog title={label} description="Record the policy basis. The decision and exact action are audit logged." onClose={onClose} busy={submitting}>
    <form className="resource-form" onSubmit={submit}>
      {target.kind === "report" && target.status === "RESOLVED" ? <label><span>Optional enforcement action</span><select value={moderationAction} onChange={(event) => setModerationAction(event.target.value as typeof moderationAction)}><option value="">Resolve without enforcement</option><option value="FLAG">Flag account</option><option value="WARN">Warn account</option><option value="SUSPEND">Suspend account</option><option value="BAN">Ban account</option><option value="REMOVE_CONTENT">Remove reported content</option>{target.report.effectiveAction ? <option value="RESTORE">Restore exact {target.report.effectiveAction.type.toLowerCase()} action</option> : null}</select></label> : null}
      <label><span>Reason</span><textarea autoFocus value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={1_000} rows={4} required /></label>
      <p className="audit-copy"><ShieldCheck size={15} /> Private evidence is excluded from list responses and audit metadata.</p>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose}>Cancel</Button><Button type="submit" disabled={submitting || reason.trim().length < 5}>{submitting ? "Recording..." : "Confirm action"}</Button></footer>
    </form>
  </ResourceDialog>;
}

export function AdminDashboard() {
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [reports, setReports] = useState<AdminReport[]>([]);
  const [reviews, setReviews] = useState<ReviewCase[]>([]);
  const [appeals, setAppeals] = useState<AppealCase[]>([]);
  const [deadLetters, setDeadLetters] = useState<StorageDeadLetter[]>([]);
  const [storageOperationsVisible, setStorageOperationsVisible] = useState(false);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<AdminTab>("overview");
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [stepUpRetry, setStepUpRetry] = useState<StepUpRequest | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<unknown>("/api/admin/metrics"), apiRequest<unknown>("/api/admin/users?limit=50"), apiRequest<unknown>("/api/admin/reports"),
      apiRequest<unknown>("/api/admin/moderation/reviews?limit=50"), apiRequest<unknown>("/api/admin/appeals"),
      apiRequest<unknown>("/api/admin/storage").then((payload) => ({ allowed: true, payload })).catch((requestError: unknown) => {
        if (requestError instanceof NexusApiError && requestError.status === 403) return { allowed: false, payload: null };
        throw requestError;
      }),
      apiRequest<unknown>("/api/me"),
    ]).then(([metricsPayload, usersPayload, reportsPayload, reviewsPayload, appealsPayload, storageResult, mePayload]) => {
      if (!active) return;
      setMetrics(parseMetrics(metricsPayload)); setUsers(parseUsers(usersPayload)); setReports(parseReports(reportsPayload));
      setReviews(parseReviews(reviewsPayload)); setAppeals(parseAppeals(appealsPayload));
      setStorageOperationsVisible(storageResult.allowed); setDeadLetters(parseStorageDeadLetters(storageResult.payload));
      setSelfId(currentUserId(mePayload)); setLoading(false);
    }).catch(() => { if (active) { setError("Admin data could not be loaded."); setLoading(false); } });
    return () => { active = false; };
  }, []);

  const filteredUsers = useMemo(() => users.filter((user) => `${user.name} ${user.headline ?? ""}`.toLowerCase().includes(query.toLowerCase())), [query, users]);
  if (loading) return <div className="card"><LoadingState label="Loading protected system metrics..." /></div>;
  if (!metrics) return <div className="card"><EmptyState title="Admin dashboard unavailable." description={error} /></div>;

  function completed(message: string) {
    if (!dialog) return;
    if (dialog.kind === "user") {
      const status = dialog.action === "BAN" ? "BANNED" : dialog.action === "SUSPEND" ? "SUSPENDED" : dialog.action === "RESTORE" ? "ACTIVE" : null;
      if (status) setUsers((items) => items.map((user) => user.id === dialog.user.id ? { ...user, status, effectiveAccountAction: dialog.action === "RESTORE" ? null : user.effectiveAccountAction } : user));
    } else setReports((items) => items.map((report) => report.id === dialog.report.id ? { ...report, status: dialog.status } : report));
    setDialog(null); setNotice(message);
  }

  function protectedRetry(operation: () => Promise<void>, scope: StepUpRequest["scope"] = "MODERATION_WRITE") {
    setStepUpRetry({ run: operation, scope });
  }

  async function retryStorageCleanup(item: StorageDeadLetter): Promise<void> {
    const execute = async () => {
      try {
        await apiRequest(`/api/admin/storage/${encodeURIComponent(item.id)}/retry`, { method: "POST" });
        setDeadLetters((items) => items.filter((candidate) => candidate.id !== item.id));
        setNotice("Cleanup retry queued.");
      } catch (requestError) {
        if (requestError instanceof NexusApiError && requestError.code === "ADMIN_REAUTHENTICATION_REQUIRED") {
          protectedRetry(execute, "DEAD_LETTER_RETRY");
          return;
        }
        setError(requestError instanceof Error ? requestError.message : "Cleanup retry could not be queued.");
      }
    };
    await execute();
  }

  async function reviewMutation(review: ReviewCase, action: "claim" | "DISMISS" | "REMOVE") {
    try {
      if (action === "claim") {
        const updated = await apiRequest<{ review: ReviewCase }>(`/api/admin/moderation/reviews/${encodeURIComponent(review.caseId)}/claim`, { method: "POST" });
        setReviews((items) => items.map((item) => item.caseId === review.caseId ? { ...item, ...updated.review } : item));
      } else {
        const reason = window.prompt(`Policy basis for ${action.toLowerCase()}:`);
        if (!reason || reason.trim().length < 10) return;
        const execute = async () => {
          try {
            const updated = await apiRequest<{ review: ReviewCase }>(`/api/admin/moderation/reviews/${encodeURIComponent(review.caseId)}`, { method: "PATCH", body: JSON.stringify({ decision: action, reason: reason.trim() }) });
            setReviews((items) => items.map((item) => item.caseId === review.caseId ? { ...item, ...updated.review } : item));
            setNotice(`Moderation case ${action === "REMOVE" ? "resolved" : "dismissed"}.`);
          } catch (requestError) {
            if (requestError instanceof NexusApiError && requestError.code === "ADMIN_REAUTHENTICATION_REQUIRED") { protectedRetry(execute); return; }
            setError(requestError instanceof Error ? requestError.message : "Moderation case could not be updated.");
          }
        };
        await execute();
      }
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Moderation case could not be updated."); }
  }

  const statCards = [
    { label: "Monthly active users", value: metrics.users.mau, detail: `${metrics.users.dau} DAU · ${metrics.users.wau} WAU`, icon: UsersRound },
    { label: "Match acceptance", value: `${metrics.matching.acceptanceRate}%`, detail: `${metrics.matching.accepted} of ${metrics.matching.generated} generated`, icon: Sparkles },
    { label: "Active connections", value: metrics.matching.activeConnections, detail: `${metrics.engagement.messages} messages sent`, icon: UserCheck },
    { label: "Open safety reports", value: metrics.safety.openReports, detail: "Open or under review", icon: ShieldCheck },
  ];

  return <div className={`admin-page ${styles.page}`}>
    <PageHeader eyebrow="Role-protected operations" title="Kinlume Admin." description="Privacy-minimized trust operations and meaningful-connection health." />
    {notice ? <div className="form-notice success admin-notice" role="status"><CheckCircle2 size={16} /> {notice}</div> : null}
    {error ? <div className="form-notice error admin-notice" role="alert">{error}</div> : null}
    <div className="admin-tabs" role="tablist" aria-label="Admin sections">
      {(["overview", "users", "reports", "reviews", "appeals", ...(storageOperationsVisible ? ["operations" as const] : [])] as const).map((name) => <button key={name} role="tab" aria-selected={tab === name} className={tab === name ? "active" : ""} onClick={() => setTab(name)}>{name.charAt(0).toUpperCase() + name.slice(1)}</button>)}
    </div>

    {tab === "overview" ? <><div className="admin-stat-grid">{statCards.map(({ label, value, detail, icon: Icon }) => <article className="card" key={label}><span><Icon size={18} /></span><p>{label}</p><strong>{value}</strong><small>{detail}</small></article>)}</div><div className="admin-overview-grid"><section className="card"><header><h2>Connection funnel</h2><BarChart3 size={18} /></header><div className="funnel-row"><div><span>Matches generated</span><strong>{metrics.matching.generated}</strong></div><i /><div><span>Accepted matches</span><strong>{metrics.matching.accepted}</strong></div><i /><div><span>Active connections</span><strong>{metrics.matching.activeConnections}</strong></div></div></section><section className="card"><header><h2>Community activity</h2><CircleGauge size={18} /></header><dl><div><dt>Opportunities</dt><dd>{metrics.engagement.opportunities}</dd></div><div><dt>Applications</dt><dd>{metrics.engagement.applications}</dd></div><div><dt>Circles</dt><dd>{metrics.engagement.circles}</dd></div><div><dt>Event RSVPs</dt><dd>{metrics.engagement.eventRsvps}</dd></div></dl></section><section className="card" aria-label="Referral activation"><header><h2>Referral activation</h2><UserCheck size={18} /></header><div className="funnel-row"><div><span>Registered</span><strong>{metrics.referrals.registered}</strong></div><i /><div><span>Onboarded</span><strong>{metrics.referrals.onboarded}</strong></div><i /><div><span>First connection</span><strong>{metrics.referrals.activated}</strong></div><i /><div><span>Rewarded</span><strong>{metrics.referrals.rewarded}</strong></div></div><p>{metrics.referrals.activationRate === null ? "\u2014 activation" : `${metrics.referrals.activationRate}% activation`}</p></section></div></> : null}

    {tab === "users" ? <section className="admin-table card"><header><div><h2>User directory</h2><p>Case-needed account data only; email and full profiles are excluded.</p></div><label><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name or headline" /></label></header><div className="admin-table-scroll" data-horizontal-scroll="" tabIndex={0} role="region" aria-label="Scrollable user directory"><table><thead><tr><th>User</th><th>Role</th><th>Plan</th><th>Status</th><th>Onboarded</th><th>Reports</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{filteredUsers.map((user) => <tr key={user.id}><td><Avatar initials={user.initials} name={user.name} size="sm" /><span><strong>{user.name}</strong><small>{user.headline ?? "No public headline"}</small></span></td><td><Tag>{user.role.toLowerCase()}</Tag></td><td>{user.plan}</td><td><Tag tone={user.status === "ACTIVE" ? "green" : "coral"}>{user.status.toLowerCase()}</Tag></td><td>{user.onboarding ? <CheckCircle2 size={16} /> : "—"}</td><td>{user.reports}</td><td>{user.createdAt}</td><td>{user.id !== selfId ? <div className="admin-row-actions"><Button size="sm" variant="quiet" onClick={() => setDialog({ kind: "user", user, action: "FLAG" })}><Flag size={13} /> Flag</Button><Button size="sm" variant="quiet" onClick={() => setDialog({ kind: "user", user, action: "WARN" })}>Warn</Button>{user.role !== "ADMIN" ? user.status === "ACTIVE" ? <><Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "user", user, action: "SUSPEND" })}>Suspend</Button><Button size="sm" variant="danger" onClick={() => setDialog({ kind: "user", user, action: "BAN" })}><Ban size={13} /> Ban</Button></> : user.effectiveAccountAction ? <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "user", user, action: "RESTORE" })}>Restore exact action</Button> : null : null}</div> : <small>Current account</small>}</td></tr>)}</tbody></table></div></section> : null}

    {tab === "reports" ? <section className="admin-report-list">{reports.length ? reports.map((report) => <article className="card" key={report.id}><span className="report-icon"><AlertTriangle size={18} /></span><div className="admin-report-body"><span><Tag tone={["OPEN", "REVIEWING"].includes(report.status) ? "coral" : "neutral"}>{report.status.toLowerCase()}</Tag><Tag>{report.reason.replaceAll("_", " ").toLowerCase()}</Tag></span><h3>{report.subjectName}</h3><p>{report.headline ?? `${report.targetType.toLowerCase()} safety report`}</p><small>{report.createdAt} · Reporter identity hidden</small></div><div className="admin-report-actions">{report.status === "OPEN" ? <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "report", report, status: "REVIEWING" })}>Start review</Button> : null}{!["RESOLVED", "DISMISSED"].includes(report.status) ? <><Button size="sm" onClick={() => setDialog({ kind: "report", report, status: "RESOLVED" })}>Resolve</Button><Button size="sm" variant="quiet" onClick={() => setDialog({ kind: "report", report, status: "DISMISSED" })}>Dismiss</Button></> : null}</div></article>) : <div className="card"><EmptyState title="No reports in the review queue." description="New safety reports will appear here without exposing reporter identity." /></div>}</section> : null}

    {tab === "reviews" ? <section className="admin-report-list">{reviews.length ? reviews.map((review) => <article className="card" key={review.caseId}><span className="report-icon"><ShieldCheck size={18} /></span><div className="admin-report-body"><span><Tag tone={["OPEN", "CLAIMED"].includes(review.status) ? "coral" : "neutral"}>{review.status.toLowerCase()}</Tag><Tag>{review.subjectType.toLowerCase().replaceAll("_", " ")}</Tag></span><h3>{review.surface ?? "Safety review"}</h3><p>Triggered by {review.trigger.toLowerCase()}. Evidence is available only after this case is claimed.</p><small>{review.createdAt}</small></div><div className="admin-report-actions">{!review.claimed ? <Button size="sm" variant="secondary" onClick={() => void reviewMutation(review, "claim")}>Claim</Button> : null}{review.claimedByYou && ["OPEN", "CLAIMED"].includes(review.status) ? <><Button size="sm" onClick={() => void reviewMutation(review, "REMOVE")}>Remove content</Button><Button size="sm" variant="quiet" onClick={() => void reviewMutation(review, "DISMISS")}>Dismiss</Button></> : null}</div></article>) : <div className="card"><EmptyState title="No moderation reviews waiting." description="Flagged or held content appears here as privacy-minimized cases." /></div>}</section> : null}

    {tab === "appeals" ? <section className="admin-report-list">{appeals.length ? appeals.map((appeal) => <article className="card" key={appeal.caseId}><span className="report-icon"><ShieldCheck size={18} /></span><div className="admin-report-body"><span><Tag tone={appeal.status === "OPEN" ? "coral" : "neutral"}>{appeal.status.toLowerCase()}</Tag><Tag>{appeal.actionCategory.toLowerCase().replaceAll("_", " ")}</Tag></span><h3>{appeal.receipt}</h3><p>{appeal.reason}</p><small>{appeal.submittedAt} · Member and reporter identity hidden from the queue</small></div></article>) : <div className="card"><EmptyState title="No open appeals." description="Appealable account and content actions appear here with opaque case references." /></div>}</section> : null}

    {tab === "operations" ? <><AdminOperations /><section className="admin-report-list" role="region" aria-label="Storage cleanup failures">
      {deadLetters.length ? deadLetters.map((item) => <article className="card" key={item.id}>
        <span className="report-icon"><Database size={18} /></span>
        <div className="admin-report-body">
          <span><Tag tone="coral">Cleanup failed</Tag><Tag>{item.purpose === "PROFILE_AVATAR" ? "Profile avatar" : "Message image"}</Tag></span>
          <h3>{item.attemptCount} attempts</h3>
          <p>{item.lastErrorCode?.replaceAll("_", " ").toLowerCase() ?? "Storage provider failure"}</p>
          <small>Last changed {item.updatedAt} · Provider keys and member identity are hidden</small>
        </div>
        <div className="admin-report-actions"><Button size="sm" variant="secondary" onClick={() => void retryStorageCleanup(item)}>Retry cleanup</Button></div>
      </article>) : <div className="card"><EmptyState title="No failed storage cleanup." description="Terminal cleanup failures will appear here for an audited operator retry." /></div>}
    </section></> : null}

    {dialog && !stepUpRetry ? <ActionDialog target={dialog} onClose={() => setDialog(null)} onComplete={completed} onStepUpRequired={protectedRetry} /> : null}
    {stepUpRetry ? <AdminStepUpDialog scopes={[stepUpRetry.scope]} onClose={() => setStepUpRetry(null)} onElevated={() => { const retry = stepUpRetry.run; setStepUpRetry(null); void retry(); }} /> : null}
  </div>;
}
