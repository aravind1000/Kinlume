"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Check, Copy, Gift, History, Link2, Mail, RefreshCw, Send, Share2, ShieldCheck, Users } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { LoadingState } from "./ui";
import { formatReferralDate, parseReferralEmail, parseReferralInvitation, parseReferralOverview, referralActivitySummary, referralRewardLabel, referralStages, type ReferralOverview } from "./referral-data";
import styles from "./referral.module.css";

const tabs = [{ id: "invite", label: "Invite people", icon: Send }, { id: "activity", label: "Activity", icon: History }, { id: "rewards", label: "Rewards", icon: Gift }] as const;
const subscribeCapabilities = () => () => undefined;
const privateSuccess = "Invitation request accepted. Eligible invitations are queued for delivery. Recipient identities and account status stay private.";
class ReferralConfirmationError extends Error {}
function safeError(error: unknown, fallback: string) {
  return error instanceof ReferralConfirmationError || error instanceof NexusApiError ? error.message : fallback;
}

export function ReferralExperience() {
  const search = useSearchParams();
  const activeTab = tabs.find(({ id }) => search.get("tab") === id)?.id ?? "invite";
  const [overview, setOverview] = useState<ReferralOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteNotice, setInviteNotice] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [activityFilter, setActivityFilter] = useState("all");
  const mounted = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);
  const sharePending = useRef(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const canShare = useSyncExternalStore(subscribeCapabilities, () => typeof navigator.share === "function", () => false);

  const load = useCallback(async (): Promise<boolean> => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLoading(true);
    setError("");
    setInviteError("");
    try {
      const parsed = parseReferralOverview(await apiRequest<unknown>("/api/referrals", { signal: controller.signal }));
      if (!mounted.current || controller.signal.aborted || reading.current !== controller) return false;
      if (!parsed) throw new ReferralConfirmationError("Referral details could not be loaded. Refresh to try again.");
      setOverview(parsed);
      setNeedsRefresh(false);
      return true;
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted || reading.current !== controller) return false;
      setOverview(null);
      setError(safeError(cause, "Referral details could not be loaded. Refresh to try again."));
      setNeedsRefresh(true);
      if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) {
        setEmail(""); setInviteNotice(""); setActionNotice("");
      }
      return false;
    } finally {
      if (mounted.current && reading.current === controller) { reading.current = null; setLoading(false); }
    }
  }, []);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; mounted.current = false; reading.current?.abort(); writing.current?.abort(); };
  }, [load]);

  async function copyLink() {
    if (!overview || loading || needsRefresh || sharePending.current) return;
    sharePending.current = true;
    setSharing(true); setActionError(""); setActionNotice("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(overview.url);
      if (mounted.current) setActionNotice("Referral link copied.");
    } catch {
      if (mounted.current) { urlRef.current?.focus(); urlRef.current?.select(); setActionNotice("Copy the selected link manually."); }
    } finally { sharePending.current = false; if (mounted.current) setSharing(false); }
  }

  async function shareLink() {
    if (!overview || loading || needsRefresh || sharePending.current || typeof navigator.share !== "function") return;
    sharePending.current = true;
    setSharing(true); setActionError(""); setActionNotice("");
    try {
      await navigator.share({ title: "Meet someone unexpected on Kinlume", text: "Join me on Kinlume and discover people you should know.", url: overview.url });
      if (mounted.current) setActionNotice("Sharing completed. Recipient delivery is managed by the app you chose.");
    } catch (cause) {
      if (mounted.current && !(cause instanceof DOMException && cause.name === "AbortError")) setActionError("The referral link could not be shared. You can still copy it below.");
    } finally { sharePending.current = false; if (mounted.current) setSharing(false); }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (writing.current || reading.current || !overview || needsRefresh) return;
    setInviteError(""); setInviteNotice("");
    const address = parseReferralEmail(email);
    if (!address) { setInviteError("Enter a valid email address of 254 characters or fewer."); return; }
    const controller = new AbortController();
    writing.current = controller;
    setInviting(true);
    try {
      const result = await apiRequest<unknown>("/api/referrals", { method: "POST", body: JSON.stringify({ email: address }), signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (!parseReferralInvitation(result)) throw new ReferralConfirmationError("The invitation could not be confirmed. Refresh your activity before trying again.");
      setEmail(""); setInviteNotice(privateSuccess);
      await load();
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      setInviteError(safeError(cause, "The invitation could not be confirmed. Refresh your activity before trying again."));
      if (!(cause instanceof NexusApiError) || cause.status === 0 || cause.status >= 500 || cause.status < 400) setNeedsRefresh(true);
      if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) {
        setOverview(null); setEmail(""); setInviteNotice(""); setActionNotice(""); setInviteError("");
        setError("Your referral access has changed. Sign in again or refresh to check access.");
      }
    } finally { if (writing.current === controller) { writing.current = null; if (mounted.current) setInviting(false); } }
  }

  const blocked = loading || inviting || needsRefresh;
  const activities = overview?.recentActivity.filter((entry) => activityFilter === "all" || (activityFilter === "rewarded" ? !!entry.rewardedAt : !entry.rewardedAt)) ?? [];

  return <div className={styles.root}>
    <header className={styles.header}><div><h1>Referrals.</h1><p>Introduce someone to a more useful network.</p></div><button className={styles.secondary} type="button" onClick={() => void load()} disabled={loading || inviting} aria-label="Refresh referrals"><RefreshCw size={15} /> <span>Refresh</span></button></header>
    <nav className={styles.navigation} aria-label="Referral sections" data-horizontal-scroll>{tabs.map(({ id, label, icon: Icon }) => <Link href={`/referrals?tab=${id}`} key={id} aria-current={activeTab === id ? "page" : undefined} scroll={false}><Icon size={15} />{label}</Link>)}</nav>
    {inviteNotice ? <p className={styles.notice} role="status"><Check size={16} />{inviteNotice}</p> : null}
    {inviteError ? <div className={styles.error} role="alert"><p>{inviteError}</p>{needsRefresh ? <button type="button" className={styles.secondary} disabled={loading || inviting} onClick={() => void load()}>Refresh activity</button> : null}</div> : null}
    {error ? <section className={styles.error} role="alert"><div><h2>Referral details could not be loaded.</h2><p>{error}</p>{inviteNotice ? <p>Your invitation request was accepted, but the updated totals are unavailable. Do not resend it to refresh your totals.</p> : null}</div><button type="button" className={styles.secondary} disabled={loading || inviting} onClick={() => void load()}>Retry</button></section> : null}
    {loading && !overview ? <section className={styles.card}><LoadingState label="Loading your referral network…" /></section> : null}
    {overview ? <>
      <section className={styles.summary} aria-label="Referral summary"><div><Users size={19} /><span><strong>{overview.count.toLocaleString("en")}</strong> invitations</span></div><div><span><strong>{overview.milestones.registered.toLocaleString("en")}</strong> registered</span></div><div><Gift size={18} /><span><strong>{overview.milestones.rewarded.toLocaleString("en")}</strong> rewarded</span></div></section>
      <div key={activeTab} className={styles.panel} aria-busy={loading || inviting}>
        {activeTab === "invite" ? <div className={styles.inviteGrid}>
          <section className={styles.card} aria-labelledby="referral-invite-title">
            <div className={styles.sectionHeader}><Link2 size={18} /><div><h2 id="referral-invite-title">Invite someone unexpected</h2><p>Your personal link connects a new signup to your referral.</p></div></div>
            <label className={styles.field}><span>Your referral link</span><input ref={urlRef} value={overview.url} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
            <div className={styles.codeRow}><label htmlFor="referral-code">Referral code</label><input id="referral-code" value={overview.code} readOnly onFocus={(event) => event.currentTarget.select()} /></div>
            <div className={styles.actions}><button className={styles.primary} type="button" onClick={() => void copyLink()} disabled={blocked || sharing}><Copy size={15} />Copy link</button>{canShare ? <button className={styles.secondary} type="button" onClick={() => void shareLink()} disabled={blocked || sharing}><Share2 size={15} />Share link</button> : null}</div>
            {actionNotice ? <p className={styles.inlineNotice} role="status">{actionNotice}</p> : null}
            {actionError ? <p className={styles.inlineError} role="alert">{actionError}</p> : null}
            <div className={styles.divider} />
            <div className={styles.sectionHeader}><Mail size={18} /><div><h2>Invite by email</h2><p>One thoughtful invitation. No contact upload or address book access.</p></div></div>
            <form onSubmit={invite} noValidate className={styles.inviteForm}><label className={styles.field}><span>Email address</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="person@example.com" autoComplete="off" maxLength={254} disabled={blocked} aria-describedby="invite-email-help" aria-invalid={!!inviteError} /></label><button type="submit" className={styles.primary} disabled={blocked}><Send size={15} />{inviting ? "Submitting…" : "Send invitation"}</button></form>
            <p id="invite-email-help" className={styles.small}>Invite people you know who would welcome an introduction. Up to 10 email requests per 24 hours; delivery is not guaranteed.</p>
          </section>
          <aside className={styles.card} aria-labelledby="referral-how-title"><h2 id="referral-how-title">How referrals work</h2><ol className={styles.steps}><li><span>1</span><div><h3>Share your link</h3><p>A new member uses your referral when they sign up.</p></div></li><li><span>2</span><div><h3>Make it meaningful</h3><p>They finish their profile and make a first mutual connection.</p></div></li><li><span>3</span><div><h3>Discover more people</h3><p>You earn five extra daily discoveries. No purchase required.</p></div></li></ol><Link className={styles.textLink} href="/referrals?tab=rewards">Explore referral rewards<ArrowRight size={14} /></Link><div className={styles.privacyNote}><ShieldCheck size={17} /><p>Only anonymous milestones appear here. We don’t reveal recipients’ identities or whether an email address owns an account.</p></div></aside>
        </div> : null}
        {activeTab === "activity" ? <section className={styles.card} aria-labelledby="referral-activity-title"><div className={styles.sectionHeader}><History size={18} /><div><h2 id="referral-activity-title">Referral activity</h2><p>Cumulative milestones, without anyone’s private details.</p></div></div><dl className={styles.funnel} aria-label="Referral progress">{referralStages.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{overview.milestones[key].toLocaleString("en")}</dd></div>)}</dl><div className={styles.activityHeader}><h3>Recent milestones <span>Latest {overview.recentActivity.length} records</span></h3><label className={styles.filter}><span>Activity filter</span><select value={activityFilter} onChange={(event) => setActivityFilter(event.target.value)}><option value="all">All activity</option><option value="rewarded">Rewarded</option><option value="in-progress">In progress</option></select></label></div>{activities.length ? <ol className={styles.activityList}>{activities.map((activity) => { const summary = referralActivitySummary(activity); return <li key={activity.id}><span className={styles.activityIcon} aria-hidden="true">{activity.rewardedAt ? <Gift size={16} /> : <Check size={16} />}</span><div><strong>{summary.title}</strong><p>Anonymous referral · {activity.rewardedAt ? referralRewardLabel(activity.rewardType ?? "") : "Progress is updated as milestones are completed."}</p></div><time dateTime={summary.date}>{formatReferralDate(summary.date)}</time></li>; })}</ol> : <div className={styles.empty}><History size={24} /><h3>{overview.recentActivity.length ? "No milestones in this view." : "No invitations yet."}</h3><p>{overview.recentActivity.length ? "Try another activity filter to see the other recent milestones." : "Your anonymous progress will appear after someone uses your link or you request an invitation."}</p>{!overview.recentActivity.length ? <Link href="/referrals?tab=invite" className={styles.textLink}>Invite someone<ArrowRight size={14} /></Link> : null}</div>}<p className={styles.small}>Dates are shown in UTC. This view does not confirm email delivery.</p></section> : null}
        {activeTab === "rewards" ? <section className={styles.card} aria-labelledby="referral-rewards-title"><div className={styles.sectionHeader}><Gift size={18} /><div><h2 id="referral-rewards-title">Your referral rewards</h2><p>More chances to find a meaningful connection.</p></div><Link className={styles.textLink} href="/billing?tab=usage">View allowances<ArrowRight size={14} /></Link></div><div className={styles.rewardCallout}><strong>+5 daily discoveries</strong><p>Earned when a referred member completes their profile and makes a first mutual connection. Rewards are applied automatically; there is nothing to redeem.</p></div><section aria-label="Earned referral rewards"><h3>Earned rewards</h3>{overview.rewards.length ? <ul className={styles.rewardList}>{overview.rewards.map((reward) => <li key={reward.type}><span>{referralRewardLabel(reward.type)}</span><strong>{reward.count.toLocaleString("en")} earned</strong></li>)}</ul> : <p className={styles.small}>No rewards earned yet. Referred members must complete their first mutual connection.</p>}</section><details className={styles.details}><summary>What should I know about rewards?</summary><ul><li>One first-connection reward per eligible referred account. A signup alone does not earn a reward.</li><li>Rewards increase product allowances, not cash, referral commissions, or recurring income.</li><li>Your current allowance and reset time are shown in <Link href="/billing?tab=usage">Plans &amp; billing</Link>. A reward does not change your subscription.</li><li>Invitations are private. We do not show recipients’ names, email addresses, or account status.</li></ul></details><div className={styles.footerLinks}><Link className={styles.textLink} href="/discover">Explore people<ArrowRight size={14} /></Link><Link className={styles.textLink} href="/help">Help &amp; privacy<ArrowRight size={14} /></Link></div></section> : null}
      </div>
    </> : null}
  </div>;
}
