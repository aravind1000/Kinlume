"use client";

import { useSyncExternalStore } from "react";
import { detectPricingCurrency, isPricingCurrency, PRICING_REGIONS, type PricingCurrency } from "@/domain/plans/pricing";

export const PRICING_STORAGE_KEY = "kinlume-pricing-currency";
const pricingEvent = "kinlume:pricing-region";
let volatilePreference: PricingCurrency | null = null;

function snapshot(): PricingCurrency {
  if (volatilePreference) return volatilePreference;
  try {
    const saved = window.localStorage.getItem(PRICING_STORAGE_KEY);
    if (isPricingCurrency(saved)) return saved;
  } catch { /* Storage is optional, including in private browsing. */ }
  let timeZone: string | undefined;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* Use browser language instead. */ }
  return detectPricingCurrency({ timeZone, languages: navigator.languages?.length ? navigator.languages : [navigator.language] });
}

function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== PRICING_STORAGE_KEY && event.key !== null) return;
    try { if (event.storageArea && event.storageArea !== window.localStorage) return; } catch { return; }
    volatilePreference = null;
    notify();
  };
  window.addEventListener(pricingEvent, notify);
  window.addEventListener("storage", onStorage);
  window.addEventListener("languagechange", notify);
  return () => {
    window.removeEventListener(pricingEvent, notify);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("languagechange", notify);
  };
}

function setCurrency(currency: PricingCurrency) {
  if (!isPricingCurrency(currency)) return;
  try {
    window.localStorage.setItem(PRICING_STORAGE_KEY, currency);
    volatilePreference = null;
  } catch { volatilePreference = currency; }
  window.dispatchEvent(new Event(pricingEvent));
}

const serverSnapshot = () => null;

export function usePricingRegion() {
  const currency = useSyncExternalStore<PricingCurrency | null>(subscribe, snapshot, serverSnapshot);
  const locale = PRICING_REGIONS.find((region) => region.currency === currency)?.locale ?? "en-US";
  return { currency, locale, setCurrency };
}
