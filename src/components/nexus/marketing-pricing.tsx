"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, RefreshCw } from "lucide-react";
import { z } from "zod";
import { PLAN_LIMITS, type ProductPlan } from "@/domain/plans/limits";
import { usePricingRegion } from "@/lib/ui/pricing-region";
import { apiRequest } from "./api-client";
import { billingFeatures, formatBillingPrice } from "./billing-data";
import { PricingRegionSelector } from "./pricing-region-selector";
import styles from "./marketing-pricing.module.css";

const codes = ["FREE", "PRO", "ELITE", "BUSINESS"] as const;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const limits = z.object({
  DAILY_DISCOVERY: count.nullable(), AI_QUERY: count.nullable(), ADVANCED_SEARCH: count.nullable(),
  HUMAN_COMPILER: count.nullable(), OPPORTUNITY_FEATURE: count.nullable(),
});
const catalogSchema = z.object({
  provider: z.enum(["mock", "stripe-compatible", "razorpay"]),
  plans: z.array(z.object({
    code: z.enum(codes), name: z.string().trim().min(1).max(80), limits,
    price: z.object({ amount: count, currency: z.string().regex(/^[A-Z]{3}$/), interval: z.literal("month") }).nullable(),
    available: z.boolean(), launchStatus: z.enum(["AVAILABLE", "UNAVAILABLE", "COMING_SOON"]),
  })).length(4),
}).superRefine((data, context) => {
  const invalid = () => context.addIssue({ code: "custom", message: "Invalid public plan catalog" });
  if (new Set(data.plans.map((plan) => plan.code)).size !== codes.length) invalid();
  for (const plan of data.plans) {
    if (plan.available !== (plan.launchStatus === "AVAILABLE")) invalid();
    if (plan.code === "FREE" && (!plan.available || plan.price !== null)) invalid();
    if (!plan.available && plan.price !== null) invalid();
    if (data.provider !== "mock" && plan.available && plan.code !== "FREE" && plan.price === null) invalid();
  }
});
type PublicCatalog = z.infer<typeof catalogSchema>;
type PublicPlan = PublicCatalog["plans"][number];

export function parsePublicPlanCatalog(value: unknown): PublicCatalog | null {
  const result = catalogSchema.safeParse(value);
  return result.success ? result.data : null;
}

const names: Record<ProductPlan, string> = { FREE: "Free", PRO: "Pro", ELITE: "Elite", BUSINESS: "Business" };
const descriptions: Record<ProductPlan, string> = {
  FREE: "Start meeting people with purpose.",
  PRO: "More room for discovery and search.",
  ELITE: "Go further with people and teams.",
  BUSINESS: "The highest allowances for one professional account.",
};
const fallbackPlans: PublicPlan[] = codes.map((code) => ({
  code, name: names[code], limits: PLAN_LIMITS[code], price: null,
  available: code === "FREE", launchStatus: code === "FREE" ? "AVAILABLE" : "UNAVAILABLE",
}));
const pricingError = "Live pricing is unavailable right now. Sign up for Free or check back for paid plan prices.";

function allowance(value: number | null) {
  return value === null ? "Unlimited" : value.toLocaleString("en");
}

export function MarketingPricing() {
  const { currency, locale, setCurrency } = usePricingRegion();
  const [catalog, setCatalog] = useState<PublicCatalog | null>(null);
  const [catalogCurrency, setCatalogCurrency] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  const activeRequest = useRef<AbortController | null>(null);

  const loadCatalog = useCallback(() => {
    if (!currency || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    void apiRequest<unknown>(`/api/plans?currency=${currency}`, { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      const parsed = parsePublicPlanCatalog(data);
      if (!parsed) throw new Error("Invalid public plan catalog");
      setCatalog(parsed);
      setCatalogCurrency(currency);
      setStatus("loaded");
    }).catch(() => {
      if (!controller.signal.aborted) {
        setCatalog(null);
        setCatalogCurrency(currency);
        setStatus("error");
      }
    }).finally(() => {
      if (activeRequest.current === controller) activeRequest.current = null;
    });
  }, [currency]);

  useEffect(() => {
    void loadCatalog();
    return () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    };
  }, [loadCatalog]);

  const currentCatalog = catalogCurrency === currency ? catalog : null;
  const isLoading = status === "loading" || catalogCurrency !== currency;
  const plans = fallbackPlans.map((fallback) => currentCatalog?.plans.find((plan) => plan.code === fallback.code) ?? fallback);
  const checkoutCurrencies = currentCatalog?.provider !== "mock" ? [...new Set(plans.flatMap((plan) => plan.price && plan.price.currency !== currency ? [plan.price.currency] : []))] : [];

  function retryPricing() {
    if (activeRequest.current) return;
    setStatus("loading");
    void loadCatalog();
  }

  return (
    <section className={styles.section} id="pricing" aria-labelledby="pricing-title">
      <div className={styles.heading}>
        <span className={styles.eyebrow}>Start with Free. Grow at your pace.</span>
        <h2 id="pricing-title">Choose the room you need to grow.</h2>
        <p>Privacy controls, blocking, reporting, and messaging after an accepted connection are included in every plan.</p>
      </div>
      <div className={styles.regionBar}>
        <PricingRegionSelector currency={currency} onChange={setCurrency} />
        <p>Monthly pricing. Change your region whenever you need.</p>
      </div>
      {(isLoading || status === "error") && <div className={styles.notice}>
        <p role="status">{isLoading ? "Checking current plan prices…" : pricingError}</p>
        {status === "error" && !isLoading && <button type="button" onClick={retryPricing}><RefreshCw size={14} aria-hidden="true" /> Retry pricing</button>}
      </div>}
      {currentCatalog?.provider === "mock" && <p className={styles.modeNote}>Test mode — no payment is collected. These are the regional catalog prices.</p>}
      {checkoutCurrencies.length > 0 && <p className={styles.modeNote}>Checkout is billed in {checkoutCurrencies.join(" or ")}. Your selected currency is not configured for these plans; the actual billing prices are shown below.</p>}
      <div className={styles.grid}>
        {plans.map((plan) => <article className={`${styles.card}${plan.code === "PRO" ? ` ${styles.featured}` : ""}`} key={plan.code} aria-labelledby={`pricing-${plan.code.toLowerCase()}`}>
          <div className={styles.cardHeading}>
            <h3 id={`pricing-${plan.code.toLowerCase()}`}>{names[plan.code]}</h3>
            {plan.code === "FREE" && <span>Start here</span>}
            {plan.code === "BUSINESS" && <span>Single account</span>}
          </div>
          <p className={styles.description}>{descriptions[plan.code]}</p>
          <div className={styles.amount}>{plan.code === "FREE" ? "Free" : plan.price ? <>{formatBillingPrice(plan.price, locale)}<small>{plan.price.currency} / month</small></> : "Price unavailable"}</div>
          <ul className={styles.highlights}>
            <li><Check size={14} aria-hidden="true" /><span>{allowance(plan.limits.DAILY_DISCOVERY)} discoveries / day</span></li>
            <li><Check size={14} aria-hidden="true" /><span>{allowance(plan.limits.AI_QUERY)} AI conversations / month</span></li>
          </ul>
          {plan.code === "BUSINESS" ? <p className={styles.futureNote}>No shared workspaces, employee seats, or organization administration. Service availability and abuse-prevention limits still apply.</p> : null}
          <div className={styles.actions}>
            {plan.code === "FREE" ? <><Link href="/signup" className={`${styles.cta} ${styles.primary}`}>Start with Free <ArrowRight size={14} aria-hidden="true" /></Link><p>No payment details needed.</p></> : <>
              <Link href="/signup" className={styles.cta}>Start free to explore {names[plan.code]} <ArrowRight size={14} aria-hidden="true" /></Link>
              <p>Upgrade in Billing after joining.</p>
              <Link href="/login" className={styles.login}>Already a member? Log in</Link>
            </>}
          </div>
        </article>)}
      </div>
      <details className={styles.comparison}>
        <summary>Compare all individual plan allowances <ChevronDown size={16} aria-hidden="true" /></summary>
        <div className={styles.comparisonGrid}>
          {plans.map((plan) => <div key={plan.code} className={styles.comparisonPlan}>
            <h3>{names[plan.code]} allowances</h3>
            <dl>{billingFeatures.map(({ key, label, period }) => <div key={key}><dt>{label}</dt><dd>{allowance(plan.limits[key])}{plan.limits[key] !== null ? ` / ${period}` : ""}</dd></div>)}</dl>
          </div>)}
        </div>
      </details>
      <p className={styles.footnote}>Prices are monthly, before applicable taxes. Live checkout uses the payment provider’s confirmed currency and amount; final totals appear before you confirm.</p>
    </section>
  );
}
