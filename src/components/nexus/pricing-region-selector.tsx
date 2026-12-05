"use client";

import { useId } from "react";
import { Globe2 } from "lucide-react";
import { isPricingCurrency, PRICING_REGIONS, type PricingCurrency } from "@/domain/plans/pricing";
import styles from "./pricing-region-selector.module.css";

export function PricingRegionSelector({ currency, onChange, disabled = false }: {
  currency: PricingCurrency | null; onChange: (currency: PricingCurrency) => void; disabled?: boolean;
}) {
  const id = useId();
  return <div className={styles.control}>
    <label htmlFor={id}><Globe2 size={15} aria-hidden="true" /> Pricing region</label>
    <select id={id} value={currency ?? ""} disabled={disabled || !currency} onChange={(event) => {
      if (isPricingCurrency(event.target.value)) onChange(event.target.value);
    }} aria-describedby={`${id}-hint`}>
      {!currency && <option value="">Finding your currency…</option>}
      {PRICING_REGIONS.map((region) => <option key={region.currency} value={region.currency}>{region.label} · {region.currency}</option>)}
    </select>
    <span id={`${id}-hint`} className={styles.hint}>Suggested from your device. Choose another region anytime.</span>
  </div>;
}
