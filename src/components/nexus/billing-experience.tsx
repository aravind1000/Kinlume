"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Check, ChevronDown, CreditCard, ExternalLink, Gauge, Info, Layers, RefreshCw, ShieldCheck } from "lucide-react";
import { usePricingRegion } from "@/lib/ui/pricing-region";
import type { PricingCurrency } from "@/domain/plans/pricing";
import { apiRequest, NexusApiError } from "./api-client";
import { LoadingState } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import { PricingRegionSelector } from "./pricing-region-selector";
import { NEXION_PROFILE_CHANGED_EVENT } from "./profile-events";
import { billingFeatures, billingUsage, formatBillingDate, formatBillingPrice, parseBilling, parseBillingAction, type Billing, type BillingPlan } from "./billing-data";
import styles from "./billing.module.css";

export { formatBillingPrice } from "./billing-data";
class BillingConfirmationError extends Error {}
const tabs = [{ id: "overview", label: "Overview", icon: CreditCard }, { id: "compare", label: "Compare plans", icon: Layers }, { id: "usage", label: "Usage", icon: Gauge }, { id: "subscription", label: "Subscription", icon: ShieldCheck }] as const;
const descriptions = { FREE: "A thoughtful start to a more useful network.", PRO: "More discoveries, focused search, and help from your Agent.", ELITE: "Room for frequent discovery and team building.", BUSINESS: "The highest allowances for one professional account." };
const businessScope = "Business covers one account. Shared workspaces, employee seats, and organization administration are not included.";
function priceLabel(plan: BillingPlan, locale: string) {
  return plan.code === "FREE" ? "Free" : plan.price ? formatBillingPrice(plan.price, locale) : "Price unavailable";
}
function renewalTerms(billing: Billing) {
  return billing.provider === "razorpay" ? `Monthly billing for up to ${billing.subscriptionCycles} billing cycles, unless cancelled earlier. A new subscription is required after the final cycle.` : "Plans renew monthly until cancelled.";
}
function statusLabel(value: string) { return value.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()); }
function Allowances({ plan }: { plan: BillingPlan }) {
  return <dl className={styles.allowances}>{billingFeatures.map(({ key, label, period }) => <div key={key}><dt>{label}</dt><dd>{plan.limits[key] === null ? "Unlimited" : `${plan.limits[key].toLocaleString("en")} / ${period}`}</dd></div>)}</dl>;
}
function UsageRow({ billing, feature, compact = false }: { billing: Billing; feature: typeof billingFeatures[number]; compact?: boolean }) {
  const meter = billingUsage(billing, feature.key);
  return <div className={styles.usageRow} data-feature={feature.key}>
    <div className={styles.usageHeading}><div><h3>{feature.label}</h3>{!compact ? <p>{feature.description}</p> : null}</div><strong>{meter.quantity.toLocaleString("en")} <span>/ {meter.limit === null ? "Unlimited" : meter.limit.toLocaleString("en")}</span></strong></div>
    {meter.limit === null ? <p className={styles.unlimited}>No plan limit</p> : <progress aria-label={`${feature.label} used`} value={Math.min(meter.quantity, meter.limit)} max={Math.max(meter.limit, 1)} />}
    <div className={styles.usageMeta}><span>{meter.remaining === null ? "Unlimited allowance" : meter.remaining === 0 ? "Limit reached" : `${meter.remaining.toLocaleString("en")} remaining`}{meter.bonus > 0 ? ` · Includes ${meter.bonus.toLocaleString("en")} referral bonus` : ""}</span><span>Resets {formatBillingDate(meter.windowEnd)} UTC</span></div>
    {!compact ? <div className={styles.usageFoot}><span>Plan allowance: {meter.base === null ? "Unlimited" : meter.base.toLocaleString("en")}{meter.bonus > 0 ? ` + ${meter.bonus.toLocaleString("en")} earned through referrals` : ""}</span><Link href={feature.href}>Open {feature.label.toLowerCase()} <ArrowRight size={13} /></Link></div> : null}
  </div>;
}

export function BillingExperience() {
  const router = useRouter();
  const search = useSearchParams();
  const { currency, locale, setCurrency } = usePricingRegion();
  const activeTab = tabs.find((tab) => tab.id === search.get("tab"))?.id ?? "overview";
  const returned = search.get("billing");
  const [billing, setBilling] = useState<Billing | null>(null);
  const [catalogCurrency, setCatalogCurrency] = useState<PricingCurrency | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewPlan, setReviewPlan] = useState<BillingPlan | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const mounted = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  // A cross-tab preference update must not interrupt an already submitted payment.
  const requestCurrency = busy !== null || redirecting ? catalogCurrency : currency;
  const catalogCurrent = currency !== null && catalogCurrency === currency;

  const load = useCallback(async (): Promise<Billing | null> => {
    if (!requestCurrency) return null;
    reading.current?.abort();
    const controller = new AbortController(); reading.current = controller;
    try {
      const payload = await apiRequest<unknown>(`/api/billing?currency=${requestCurrency}`, { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return null;
      const parsed = parseBilling(payload);
      if (!parsed) throw new BillingConfirmationError("Your billing details could not be verified. No plan or payment assumptions have been applied.");
      setBilling(parsed); setCatalogCurrency(requestCurrency); setError(""); setNeedsRefresh(false);
      // A new snapshot must not silently change the plan or subscription a
      // person is confirming. Require review again after an external refresh.
      if (!mutation.current) { setReviewPlan(null); setCancelOpen(false); setNotice(""); }
      return parsed;
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted) return null;
      setBilling(null); setReviewPlan(null); setCancelOpen(false); setNotice("");
      setError(cause instanceof NexusApiError || cause instanceof BillingConfirmationError ? cause.message : "Your billing details could not be loaded.");
      return null;
    } finally {
      if (reading.current === controller) {
        reading.current = null;
        if (mounted.current) { setLoading(false); setRefreshing(false); }
      }
    }
  }, [requestCurrency]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; reading.current?.abort(); mutation.current?.abort(); };
  }, []);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) { setRefreshing(true); void load(); } });
    return () => { active = false; reading.current?.abort(); };
  }, [load]);
  useEffect(() => {
    if (returned !== "success") return;
    let active = true; let attempts = 0; let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!active) return;
      if (!mutation.current && !reading.current) { attempts += 1; setRefreshing(true); await load(); }
      if (active && attempts < 5) timer = setTimeout(() => void check(), 2500);
    };
    timer = setTimeout(() => void check(), 2500);
    return () => { active = false; clearTimeout(timer); };
  }, [load, returned]);
  const disabled = busy !== null || refreshing || redirecting;
  const writeDisabled = disabled || needsRefresh || !catalogCurrent;

  function refresh() { setRefreshing(true); void load(); }
  function changeCurrency(value: PricingCurrency) {
    if (mutation.current || busy !== null || redirecting || value === currency) return;
    reading.current?.abort(); setReviewPlan(null); setCancelOpen(false); setNotice(""); setCurrency(value);
  }

  function checkoutAllowed(plan: BillingPlan) {
    if (!billing || plan.code === "FREE" || plan.code === billing.planCode || !billing.plans.find((item) => item.code === plan.code)?.available) return false;
    if (billing.checkoutStatus === "AVAILABLE") return true;
    return billing.checkoutStatus === "RETRY_SAME_PLAN" && billing.checkoutPlanCode === plan.code;
  }
  function choose(plan: BillingPlan) {
    if (!billing || writeDisabled || reading.current || mutation.current) return;
    if (plan.code === "FREE" && billing.canCancel) { setCancelOpen(true); return; }
    if (billing.checkoutStatus === "MANAGE_SUBSCRIPTION" && billing.canManage) { void act("portal"); return; }
    if (checkoutAllowed(plan)) { setReviewPlan(plan); setError(""); }
  }
  async function act(action: "checkout" | "portal" | "cancel", plan?: BillingPlan) {
    if (!billing || mutation.current || reading.current || writeDisabled) return;
    if (action === "checkout" && (!plan || !checkoutAllowed(plan) || reviewPlan?.code !== plan.code)) return;
    if (action === "portal" && !billing.canManage) return;
    if (action === "cancel" && (!billing.canCancel || !cancelOpen)) return;
    const controller = new AbortController(); mutation.current = controller;
    setBusy(action); setError(""); setNotice("");
    try {
      const payload = await apiRequest<unknown>(`/api/billing/${action}`, { method: "POST", signal: controller.signal, ...(plan ? { body: JSON.stringify({ planCode: plan.code }) } : {}) });
      if (!mounted.current || controller.signal.aborted) return;
      const result = parseBillingAction(payload, action, billing, window.location.origin);
      if (!result) throw new BillingConfirmationError("The billing action was not confirmed safely. Refresh your plan before trying again.");
      if (action === "portal" || action === "checkout" && billing.provider !== "mock") {
        if (!("destination" in result)) throw new BillingConfirmationError("A secure billing destination was not returned.");
        setRedirecting(true); window.location.assign(result.destination); return;
      }
      setRefreshing(true);
      const fresh = await load();
      if (!mounted.current || controller.signal.aborted) return;
      if (!fresh) { setNeedsRefresh(true); return; }
      if (action === "cancel") {
        if (!("cancelAtPeriodEnd" in result) || fresh.managedSubscription?.id !== result.subscriptionId || !fresh.managedSubscription.cancelAtPeriodEnd || fresh.managedSubscription.currentPeriodEnd !== result.currentPeriodEnd) throw new BillingConfirmationError("Cancellation is not yet reflected in your account. Refresh to verify its status before trying again.");
        setCancelOpen(false); setNotice(`Renewal cancelled. The current subscription period ends ${formatBillingDate(result.currentPeriodEnd)} UTC.`);
      } else {
        if (!plan || !("subscriptionId" in result) || fresh.planCode !== plan.code || fresh.managedSubscription?.id !== result.subscriptionId) throw new BillingConfirmationError("The plan change is not yet reflected in your account. Refresh to verify it before trying again.");
        setReviewPlan(null); setNotice(`Kinlume ${plan.code} is active in test mode. No money was charged.`);
        router.replace("/billing?tab=overview", { scroll: false });
      }
      window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT));
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted) return;
      setRedirecting(false); setNeedsRefresh(true); setReviewPlan(null); setCancelOpen(false);
      if (cause instanceof NexusApiError && [401, 403, 404].includes(cause.status)) setBilling(null);
      setError(cause instanceof NexusApiError || cause instanceof BillingConfirmationError ? cause.message : "The billing action could not be completed. Refresh before trying again.");
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (mounted.current) setBusy(null);
    }
  }
  const subscription = billing?.managedSubscription;
  const checkoutCurrencies = billing?.provider !== "mock" ? [...new Set(billing?.plans.flatMap((plan) => plan.price && plan.price.currency !== currency ? [plan.price.currency] : []) ?? [])] : [];
  const validAccess = billing && subscription && billing.planCode === subscription.plan.code && ["ACTIVE", "TRIALING"].includes(subscription.billingStatus);
  function planButton(plan: BillingPlan) {
    if (!billing) return null;
    const portal = billing.checkoutStatus === "MANAGE_SUBSCRIPTION" && plan.code !== "FREE";
    const resumable = billing.checkoutStatus === "RETRY_SAME_PLAN" && billing.checkoutPlanCode === plan.code;
    const available = plan.code === "FREE" ? billing.canCancel : portal ? billing.canManage && plan.code !== billing.planCode : checkoutAllowed(plan);
    const label = plan.code === billing.planCode ? "Current plan" : plan.code === "FREE" ? subscription?.cancelAtPeriodEnd ? "Free after current period" : "Switch after current period" : portal ? billing.canManage ? "Change in billing portal" : "Current subscription active" : resumable ? `Resume ${plan.name} checkout` : !plan.available ? "Temporarily unavailable" : billing.provider === "mock" ? `Try ${plan.name}` : `Choose ${plan.name}`;
    return <button type="button" className={plan.code === "PRO" ? styles.primary : styles.secondary} disabled={writeDisabled || !available} onClick={() => choose(plan)}>{label}</button>;
  }

  return <div className={`${styles.root} billing-page`}>
    <header className={styles.header}><div><h1>Plans &amp; billing.</h1><p>More useful connections. A plan that fits your pace.</p></div><Link href="/settings?tab=plan#plan" className={styles.textLink}>Back to settings <ArrowRight size={14} /></Link></header>
    <nav className={styles.navigation} aria-label="Billing sections" data-horizontal-scroll>{tabs.map(({ id, label, icon: Icon }) => <Link key={id} href={`/billing?tab=${id}`} scroll={false} aria-current={activeTab === id ? "page" : undefined} aria-disabled={busy !== null || redirecting || undefined} onClick={(event) => { if (mutation.current || redirecting) event.preventDefault(); }}><Icon size={15} /><span>{label}</span></Link>)}</nav>
    {error ? <div className={styles.error} role="alert"><span>{error}</span><button type="button" className={styles.textButton} disabled={disabled} onClick={refresh}>Refresh plan</button></div> : null}
    {notice ? <div className={styles.notice} role="status"><Check size={15} /><span>{notice}</span></div> : null}
    {returned === "success" ? <div className={styles.notice} role="status"><Info size={16} /><span>You’re back from checkout. Your plan updates once payment is confirmed by the provider—not from this link. Refresh if confirmation is taking longer than expected.</span></div> : returned === "cancelled" ? <div className={styles.notice} role="status">Checkout was closed. Your confirmed plan is shown below.</div> : null}
    {loading ? <section className={styles.section}><LoadingState label="Loading plans and usage…" /></section> : !billing ? <section className={styles.empty}><CreditCard size={26} /><h2>Your billing details are unavailable.</h2><p>Refresh to verify your current plan before making changes.</p><button className={styles.primary} disabled={refreshing} onClick={refresh}>{refreshing ? "Loading…" : "Retry billing"}</button></section> : <>
      {billing.provider === "mock" ? <div className={styles.demo}><Info size={15} /><span><strong>Test mode — no payment is collected.</strong> Regional catalog prices are shown below. Plan changes only update this test account.</span></div> : null}
      <section className={styles.current} aria-labelledby="current-plan-title"><div className={styles.currentIcon}><CreditCard size={23} /></div><div className={styles.currentText}><small>Your current access</small><h2 id="current-plan-title">Kinlume {billing.planCode}</h2><p>{subscription ? `${subscription.plan.name} subscription · ${statusLabel(subscription.billingStatus)} · ${subscription.cancelAtPeriodEnd ? "Ends" : "Period ends"} ${formatBillingDate(subscription.currentPeriodEnd)} UTC` : "No recurring subscription is attached to this account."}</p>{subscription?.cancelAtPeriodEnd ? <span className={styles.badge}>Renewal cancelled</span> : null}</div><button type="button" className={styles.secondary} disabled={disabled} onClick={refresh}><RefreshCw size={14} className={refreshing ? styles.spin : ""} />{refreshing ? "Refreshing…" : "Refresh plan"}</button></section>
      {subscription?.billingStatus === "PAST_DUE" ? <div className={styles.error} role="alert"><span>Payment needs attention. Current access is {billing.planCode.toLowerCase()}. {billing.canManage ? "Update your payment method through billing management." : "Contact support to review the failed payment; do not open a second subscription."}</span>{billing.canManage ? <button className={styles.textButton} disabled={writeDisabled} onClick={() => void act("portal")}>Manage billing</button> : <Link href="/help">Contact support</Link>}</div> : null}
      {billing.checkoutStatus === "MANAGE_SUBSCRIPTION" && !billing.canManage ? <div className={styles.notice} role="status"><Info size={16} /><span>A subscription is already attached to this account. To select another plan, cancel renewal and wait for the current subscription to end. This prevents overlapping charges.</span><Link href="/billing?tab=subscription">View subscription</Link></div> : null}
      {billing.checkoutStatus === "PENDING" || billing.checkoutStatus === "REVIEW_REQUIRED" || billing.checkoutStatus === "RETRY_SAME_PLAN" ? <div className={styles.notice} role="status"><Info size={16} /><span>{billing.checkoutStatus === "PENDING" ? "A previous payment is being confirmed. Starting another checkout is disabled until its status is resolved." : billing.checkoutStatus === "REVIEW_REQUIRED" ? "Your billing account needs review before another checkout can start." : "An unfinished checkout already exists. You can resume only that plan to avoid duplicate purchases."}</span>{billing.checkoutStatus === "REVIEW_REQUIRED" ? <Link href="/help">Get help</Link> : billing.checkoutStatus === "RETRY_SAME_PLAN" ? <Link href="/billing?tab=compare">Review checkout <ArrowRight size={13} /></Link> : null}</div> : null}
      <div className={styles.content} key={activeTab}>
        {activeTab === "overview" ? <>
          <section className={styles.section}><header><h2>Your plan, at a glance</h2><Link href="/billing?tab=usage" className={styles.textLink}>All usage <ArrowRight size={14} /></Link></header>{billingFeatures.slice(0, 2).map((feature) => <UsageRow key={feature.key} billing={billing} feature={feature} compact />)}</section>
          <section className={styles.section}><header><h2>Make your next move</h2></header><div className={styles.links}><Link href="/billing?tab=compare"><Layers size={18} /><span><strong>Compare plans</strong><small>See prices and allowances side by side.</small></span><ArrowRight size={15} /></Link><Link href="/billing?tab=subscription"><ShieldCheck size={18} /><span><strong>Manage your subscription</strong><small>Review renewal, payment management, and recent plans.</small></span><ArrowRight size={15} /></Link><Link href="/referrals"><CreditCard size={18} /><span><strong>Your referral rewards</strong><small>Track earned allowances already included in your usage.</small></span><ArrowRight size={15} /></Link></div></section>
        </> : null}
        {activeTab === "compare" ? <section className={styles.section} aria-labelledby="compare-plans-title"><header><div><h2 id="compare-plans-title">Find your fit</h2><p>Monthly plans. Compare actual allowances before choosing.</p></div><PricingRegionSelector currency={currency} onChange={changeCurrency} disabled={busy !== null || redirecting} /></header>{catalogCurrent && checkoutCurrencies.length > 0 ? <p className={styles.currencyNote}>Checkout is billed in {checkoutCurrencies.join(" or ")}. Your selected currency is not configured for these plans; the actual billing prices are shown below.</p> : null}<div className={styles.plans} aria-busy={!catalogCurrent}>{billing.plans.map((plan) => <article key={plan.code} className={styles.plan}>
          <div className={styles.planTop}><div className={styles.planTitle}><h3>{plan.name}</h3>{plan.code === billing.planCode ? <span className={styles.badge}>Current</span> : null}<p>{descriptions[plan.code]}</p></div><div className={styles.price}>{plan.code !== "FREE" && !catalogCurrent ? "Updating price…" : priceLabel(plan, locale)}{plan.price && catalogCurrent ? <small>{plan.price.currency} / month</small> : null}</div><div className={styles.planAction}>{planButton(plan)}</div></div>
          <details className={styles.planDetails}><summary>View {plan.name} allowances <ChevronDown size={14} /></summary><Allowances plan={plan} /></details>
          {plan.code === "BUSINESS" ? <p className={styles.scopeNote}>{businessScope} Usage remains subject to service availability and abuse prevention.</p> : null}
        </article>)}</div><div className={styles.planFoot}><Info size={15} /><p>Comparison shows base plan allowances. Your earned referral bonuses appear in Usage.{billing.provider !== "mock" ? ` ${renewalTerms(billing)} Final taxes, totals, and any plan-change charges are shown in the payment provider before you confirm.` : " Regional prices are catalog rates; test plan changes collect no payment."}</p></div></section> : null}
        {activeTab === "usage" ? <section className={styles.section} aria-labelledby="usage-title"><header><div><h2 id="usage-title">Your usage</h2><p>Discovery resets daily at midnight UTC. Other allowances reset on the first of each month—not your subscription renewal date.</p></div></header>{billingFeatures.map((feature) => <UsageRow key={feature.key} billing={billing} feature={feature} />)}<p className={styles.updated}>Snapshot updated {formatBillingDate(billing.generatedAt, true)} UTC. Refresh for the latest usage.</p></section> : null}
        {activeTab === "subscription" ? <>
          <section className={styles.section}><header><h2>Subscription &amp; payments</h2></header><div className={styles.subscriptionBody}>{subscription ? <><dl className={styles.subscriptionDetails}><div><dt>Subscription</dt><dd>{subscription.plan.name}</dd></div><div><dt>Status</dt><dd>{statusLabel(subscription.billingStatus)}</dd></div><div><dt>Current period</dt><dd>{formatBillingDate(subscription.currentPeriodStart)} – {formatBillingDate(subscription.currentPeriodEnd)} UTC</dd></div><div><dt>Renewal</dt><dd>{subscription.cancelAtPeriodEnd ? "Cancelled at period end" : billing.provider === "razorpay" ? "Renews monthly until the provider's final billing cycle, unless cancelled earlier" : "Renews monthly unless cancelled"}</dd></div></dl>{subscription.cancelAtPeriodEnd ? <p>{validAccess ? "Your current paid access continues until the period ends." : "Cancellation does not restore paid access or erase outstanding payment obligations."} {billing.provider === "mock" ? "This is a local billing simulation." : billing.canManage ? "Use billing management to review available renewal options." : "Contact support if you need help with this subscription."}</p> : null}</> : <p>You do not have a managed recurring subscription. Compare plans whenever you need more room.</p>}
          <div className={styles.actions}>{billing.canManage ? <button className={styles.primary} disabled={writeDisabled} onClick={() => void act("portal")}><ExternalLink size={14} />{busy === "portal" ? "Opening…" : "Manage billing"}</button> : null}{billing.canCancel ? <button className={styles.secondary} disabled={writeDisabled} onClick={() => setCancelOpen(true)}>Cancel renewal</button> : null}<Link className={styles.textLink} href="/billing?tab=compare">Compare plans <ArrowRight size={14} /></Link></div>
          <div className={styles.paymentNote}><ShieldCheck size={16} /><p>{billing.provider === "mock" ? "Test billing has no invoices, receipts, or payment methods. Real payment records are not fabricated." : billing.provider === "razorpay" ? "Payments are handled securely by Razorpay. Cancel renewal here; contact support for payment receipts or payment-method issues. There is no self-service billing portal in this integration. Kinlume does not store your card details." : billing.canManage ? "Invoices, payment methods, and subscription changes are managed securely in the billing portal. Kinlume does not store your card details." : "A billing portal becomes available when a provider billing account is connected. Contact support if an expected account is missing."}</p></div></div></section>
          <section className={styles.section}><header><div><h2>Recent subscriptions</h2><p>Your five most recent subscription records. These are not payment receipts.</p></div></header>{billing.subscriptions.length ? <ul className={styles.history}>{billing.subscriptions.map((item) => <li key={item.id}><span className={styles.historyIcon}><CreditCard size={16} /></span><div><strong>{item.plan.name}</strong><small>{formatBillingDate(item.currentPeriodStart)} – {formatBillingDate(item.currentPeriodEnd)} UTC{item.provider === "mock" ? " · Test mode" : ""}</small></div><span className={styles.badge}>{item.cancelAtPeriodEnd && ["ACTIVE", "TRIALING"].includes(item.billingStatus) ? "Ends at period end" : statusLabel(item.billingStatus)}</span></li>)}</ul> : <p className={styles.emptyHistory}>Your subscription history will appear here after you choose a paid or test plan.</p>}</section>
        </> : null}
      </div>
      <p className={styles.footer}><ShieldCheck size={14} /> Account access is based on verified subscription state. Need help? <Link href="/help">Help &amp; safety</Link></p>
    </>}
    {reviewPlan && billing && (catalogCurrent || busy !== null) ? <ResourceDialog title={`Review ${reviewPlan.name} plan`} description={billing.provider === "mock" ? "This changes your test plan. No card is required and no money is charged." : "Review the monthly plan before continuing to the secure payment provider. You confirm payment there."} busy={busy !== null} onClose={() => { if (!mutation.current) setReviewPlan(null); }}><div className={styles.dialogBody}><div className={styles.reviewPrice}><strong>{priceLabel(reviewPlan, locale)}</strong>{reviewPlan.price ? <span>{reviewPlan.price.currency} per month, before applicable taxes</span> : null}</div><Allowances plan={reviewPlan} />{reviewPlan.code === "BUSINESS" ? <p>{businessScope}</p> : null}<p>{billing.provider === "mock" ? "Your previous test subscription, if any, is replaced. Usage already recorded this month is not reset." : `${renewalTerms(billing)} Final totals are displayed before payment; cancellation stops future renewal, subject to the provider’s billing terms.`}</p>{billing.provider === "razorpay" ? <p>After paying in Razorpay, return to Plans &amp; billing and select Refresh plan. Access changes only after your payment is verified; a payment receipt alone does not instantly update this page.</p> : null}<footer><button className={styles.secondary} disabled={busy !== null} onClick={() => setReviewPlan(null)}>Not now</button><button className={styles.primary} disabled={writeDisabled} onClick={() => void act("checkout", reviewPlan)}>{busy === "checkout" ? "Confirming…" : billing.provider === "mock" ? "Activate test plan" : "Continue to secure checkout"}</button></footer></div></ResourceDialog> : null}
    {cancelOpen && billing && subscription ? <ResourceDialog title="Cancel renewal?" description="Review what changes before confirming. This action does not delete your account." busy={busy !== null} onClose={() => { if (!mutation.current) setCancelOpen(false); }}><div className={styles.dialogBody}><p>{validAccess ? `Your current ${subscription.plan.name} access continues until ${formatBillingDate(subscription.currentPeriodEnd)} UTC. After that, Free allowances apply.` : `Your ${subscription.plan.name} subscription period ends ${formatBillingDate(subscription.currentPeriodEnd)} UTC. Your current access is ${billing.planCode}; cancellation does not restore paid access.`}</p><p>Cancellation stops future renewal. It does not reset usage, delete connections or conversations, or automatically issue a refund.</p><footer><button className={styles.secondary} disabled={busy !== null} onClick={() => setCancelOpen(false)}>Keep subscription</button><button className={styles.danger} disabled={writeDisabled} onClick={() => void act("cancel")}>{busy === "cancel" ? "Cancelling…" : "Cancel renewal"}</button></footer></div></ResourceDialog> : null}
  </div>;
}
