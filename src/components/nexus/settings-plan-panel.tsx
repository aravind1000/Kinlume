"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CreditCard, Info, LockKeyhole, RefreshCw } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { billingFeatures, billingUsage, formatBillingDate, parseBilling, type Billing } from "./billing-data";
import styles from "./settings-plan-panel.module.css";

/** A read-only overview: all subscription mutations stay in the billing workspace. */
export function SettingsPlanPanel() {
  const [billing, setBilling] = useState<Billing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<unknown>("/api/billing", { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      const verified = parseBilling(payload);
      if (!verified) throw new Error("Unexpected billing response");
      setBilling(verified); setError("");
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setBilling(null);
      setError(cause instanceof NexusApiError ? cause.message : "Your current plan and usage could not be verified. Please try again.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);

  const subscription = billing?.managedSubscription;
  const summary = subscription
    ? subscription.cancelAtPeriodEnd
      ? `Renewal is cancelled. The subscription period ends ${formatBillingDate(subscription.currentPeriodEnd)}.`
      : `${subscription.billingStatus === "TRIALING" ? "Trial" : "Current subscription period"} ends ${formatBillingDate(subscription.currentPeriodEnd)}.`
    : billing?.planCode === "FREE" ? "Start making meaningful connections with your included allowances." : "Your available features follow the plan shown here.";
  const highlightedFeatures = billingFeatures.filter((feature) => feature.key === "DAILY_DISCOVERY" || feature.key === "AI_QUERY");

  return <section className={styles.panel} id="plan" aria-labelledby="settings-plan-heading">
    <header className={styles.header}><h2 id="settings-plan-heading">Plan &amp; billing</h2><p>Your current access, real usage, and subscription controls.</p></header>
    {loading ? <div className={styles.state}><p role="status">Loading your current plan and usage…</p></div> : error || !billing ? <div className={styles.state}><p role="alert">{error || "Your billing details are unavailable."}</p><button type="button" className={styles.retry} onClick={() => { setLoading(true); setBilling(null); setError(""); setRefresh((value) => value + 1); }}><RefreshCw size={14} /> Retry loading plan</button></div> : <>
      <div className={styles.summary}><span className={styles.icon}><CreditCard size={20} /></span><div><small>Current plan</small><div className={styles.title}><h3>Kinlume {billing.planCode}</h3>{subscription?.cancelAtPeriodEnd ? <span className={styles.badge}>Renewal cancelled</span> : subscription?.billingStatus === "TRIALING" ? <span className={styles.badge}>Trial</span> : null}</div><p className={styles.description}>{summary}</p></div></div>
      {subscription?.billingStatus === "PAST_DUE" ? <div className={`${styles.notice} ${styles.warning}`} role="alert"><Info size={14} /><p>Payment needs attention. Your current access is shown above; review your subscription to resolve the payment issue.</p></div> : null}
      {billing.checkoutStatus === "PENDING" || billing.checkoutStatus === "REVIEW_REQUIRED" || billing.checkoutStatus === "RETRY_SAME_PLAN" ? <div className={styles.notice} role="status"><Info size={14} /><p>A billing update needs attention. Open subscription details to check its status before starting another change.</p></div> : null}
      {billing.provider === "mock" ? <div className={styles.notice}><Info size={14} /><p>Test mode — no payment is collected. Plan changes only update this test account.</p></div> : null}
      <dl className={styles.usage} aria-label="Current plan usage">{highlightedFeatures.map(({ key, label }) => {
        const usage = billingUsage(billing, key);
        return <div key={key}><dt>{label}</dt><dd>{usage.quantity.toLocaleString("en")} / {usage.limit === null ? "Unlimited" : usage.limit.toLocaleString("en")}<small>{usage.bonus > 0 ? `Includes ${usage.bonus.toLocaleString("en")} referral bonus · ` : ""}Resets {formatBillingDate(usage.windowEnd)} (UTC)</small></dd>{usage.limit === null ? null : <progress aria-label={`${label} used`} value={Math.min(usage.quantity, usage.limit)} max={Math.max(usage.limit, 1)} />}</div>;
      })}</dl>
      <nav className={styles.links} aria-label="Plan details"><Link href="/billing?tab=compare">Compare plans <ArrowRight size={13} /></Link><Link href="/billing?tab=usage">View all usage <ArrowRight size={13} /></Link><Link href="/billing?tab=subscription">Subscription details <ArrowRight size={13} /></Link></nav>
    </>}
    <footer className={styles.footer}><Link className={styles.primary} href="/billing">Plans &amp; billing <ArrowRight size={14} /></Link><Link className={styles.referral} href="/referrals">Your referrals <ArrowRight size={13} /></Link></footer>
    <div className={styles.security}><LockKeyhole size={13} /><span>Payment details stay with the billing provider. Prices and final totals are shown before you confirm payment.</span></div>
  </section>;
}
