import type { ProductPlan } from "./limits";

export const PRICING_CURRENCIES = ["INR", "USD", "EUR", "GBP", "CAD", "AUD", "SGD", "AED", "JPY"] as const;
export type PricingCurrency = typeof PRICING_CURRENCIES[number];
export type PaidPlan = Exclude<ProductPlan, "FREE">;

export const PRICING_REGIONS = [
  { currency: "INR", label: "India", locale: "en-IN" },
  { currency: "USD", label: "United States / International", locale: "en-US" },
  { currency: "EUR", label: "Euro area", locale: "en-IE" },
  { currency: "GBP", label: "United Kingdom", locale: "en-GB" },
  { currency: "CAD", label: "Canada", locale: "en-CA" },
  { currency: "AUD", label: "Australia", locale: "en-AU" },
  { currency: "SGD", label: "Singapore", locale: "en-SG" },
  { currency: "AED", label: "United Arab Emirates", locale: "en-AE" },
  { currency: "JPY", label: "Japan", locale: "ja-JP" },
] as const satisfies readonly { currency: PricingCurrency; label: string; locale: string }[];

// Monthly starter catalog in currency minor units, not exchange-rate estimates.
// Live payment adapters remain authoritative for the actual checkout price.
const catalog: Readonly<Record<PricingCurrency, Readonly<Record<PaidPlan, number>>>> = Object.freeze({
  INR: Object.freeze({ PRO: 29_900, ELITE: 79_900, BUSINESS: 249_900 }),
  USD: Object.freeze({ PRO: 900, ELITE: 1_900, BUSINESS: 4_900 }),
  EUR: Object.freeze({ PRO: 900, ELITE: 1_900, BUSINESS: 4_900 }),
  GBP: Object.freeze({ PRO: 700, ELITE: 1_500, BUSINESS: 3_900 }),
  CAD: Object.freeze({ PRO: 1_200, ELITE: 2_600, BUSINESS: 6_900 }),
  AUD: Object.freeze({ PRO: 1_500, ELITE: 2_900, BUSINESS: 7_900 }),
  SGD: Object.freeze({ PRO: 1_200, ELITE: 2_600, BUSINESS: 6_900 }),
  AED: Object.freeze({ PRO: 2_900, ELITE: 6_900, BUSINESS: 17_900 }),
  JPY: Object.freeze({ PRO: 1_200, ELITE: 2_900, BUSINESS: 7_900 }),
});

export function isPricingCurrency(value: unknown): value is PricingCurrency {
  return typeof value === "string" && PRICING_CURRENCIES.some((currency) => currency === value);
}

export function getRegionalPlanPrice(plan: PaidPlan, currency: PricingCurrency = "USD") {
  return { amount: catalog[currency][plan], currency, interval: "month" as const };
}

const euroCountries = new Set(["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]);
const countryCurrencies: Readonly<Record<string, PricingCurrency>> = { IN: "INR", US: "USD", GB: "GBP", CA: "CAD", AU: "AUD", SG: "SGD", AE: "AED", JP: "JPY" };
const timezoneCountries: Readonly<Record<string, string>> = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Singapore": "SG", "Asia/Dubai": "AE", "Asia/Tokyo": "JP",
  "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR", "Europe/Berlin": "DE", "Europe/Rome": "IT",
  "Europe/Madrid": "ES", "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Lisbon": "PT", "Europe/Vienna": "AT",
  "Europe/Helsinki": "FI", "Europe/Athens": "GR", "Europe/Tallinn": "EE", "Europe/Riga": "LV", "Europe/Vilnius": "LT",
  "Europe/Bratislava": "SK", "Europe/Ljubljana": "SI", "Europe/Zagreb": "HR", "Europe/Luxembourg": "LU", "Europe/Malta": "MT", "Asia/Nicosia": "CY",
  "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Los_Angeles": "US",
  "America/Phoenix": "US", "America/Anchorage": "US", "Pacific/Honolulu": "US",
  "America/Toronto": "CA", "America/Vancouver": "CA", "America/Edmonton": "CA", "America/Winnipeg": "CA", "America/Halifax": "CA", "America/St_Johns": "CA", "America/Regina": "CA",
};

function currencyForCountry(country: string | undefined): PricingCurrency | null {
  if (!country) return null;
  const code = country.toUpperCase();
  return countryCurrencies[code] ?? (euroCountries.has(code) ? "EUR" : null);
}

/** A display preference only; never evidence of residency or payment eligibility. */
export function detectPricingCurrency({ countryCode, timeZone, languages = [] }: {
  countryCode?: string; timeZone?: string; languages?: readonly string[];
}): PricingCurrency {
  const explicit = currencyForCountry(countryCode);
  if (explicit) return explicit;
  // Many Indian browsers use en-US; the device timezone is a better initial hint.
  const timezoneCountry = timeZone && Object.hasOwn(timezoneCountries, timeZone) ? timezoneCountries[timeZone] : undefined;
  const local = currencyForCountry(timeZone?.startsWith("Australia/") ? "AU" : timezoneCountry);
  if (local) return local;
  for (const language of languages) {
    try {
      // Do not maximize a language-only locale into an invented country.
      const currency = currencyForCountry(new Intl.Locale(language).region);
      if (currency) return currency;
    } catch { /* Ignore malformed or unsupported browser hints. */ }
  }
  return "USD";
}
