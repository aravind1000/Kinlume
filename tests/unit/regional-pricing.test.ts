import { describe, expect, it } from "vitest";
import { detectPricingCurrency, getRegionalPlanPrice, isPricingCurrency, PRICING_CURRENCIES, PRICING_REGIONS } from "@/domain/plans/pricing";

describe("regional monthly catalog", () => {
  it.each(PRICING_CURRENCIES)("has complete positive increasing %s prices", (currency) => {
    const prices = (["PRO", "ELITE", "BUSINESS"] as const).map((code) => getRegionalPlanPrice(code, currency));
    prices.forEach((price) => {
      expect(price).toMatchObject({ currency, interval: "month" });
      expect(Number.isSafeInteger(price.amount)).toBe(true);
      expect(price.amount).toBeGreaterThan(0);
    });
    expect(prices[1]!.amount).toBeGreaterThan(prices[0]!.amount);
    expect(prices[2]!.amount).toBeGreaterThan(prices[1]!.amount);
    expect(PRICING_REGIONS.filter((region) => region.currency === currency)).toHaveLength(1);
  });
  it("uses fixed India prices and defaults to the international catalog", () => {
    expect(getRegionalPlanPrice("PRO", "INR").amount).toBe(29_900);
    expect(getRegionalPlanPrice("ELITE", "INR").amount).toBe(79_900);
    expect(getRegionalPlanPrice("BUSINESS", "INR").amount).toBe(249_900);
    expect(getRegionalPlanPrice("PRO")).toEqual({ amount: 900, currency: "USD", interval: "month" });
    expect(getRegionalPlanPrice("PRO", "JPY").amount).toBe(1_200);
  });
  it("does not expose mutable catalog rows", () => {
    getRegionalPlanPrice("PRO", "INR").amount = 1;
    expect(getRegionalPlanPrice("PRO", "INR").amount).toBe(29_900);
  });
  it.each([null, undefined, "inr", "XYZ", "constructor", "__proto__", 42])("rejects unsupported currency %s", (input) => {
    expect(isPricingCurrency(input)).toBe(false);
  });
});

describe("privacy-friendly currency hints", () => {
  it.each([
    ["Asia/Calcutta", "INR"], ["Asia/Kolkata", "INR"], ["Asia/Tokyo", "JPY"], ["Asia/Dubai", "AED"],
    ["Asia/Singapore", "SGD"], ["America/Toronto", "CAD"], ["America/Los_Angeles", "USD"],
    ["Australia/Sydney", "AUD"], ["Europe/Berlin", "EUR"], ["Europe/London", "GBP"],
  ])("uses the device timezone %s without geolocation", (timeZone, currency) => {
    expect(detectPricingCurrency({ timeZone, languages: ["en-US"] })).toBe(currency);
  });
  it.each([["en-IN", "INR"], ["fr-CA", "CAD"], ["de-DE", "EUR"], ["en-GB", "GBP"], ["en-AU", "AUD"], ["ja-JP", "JPY"]])("falls back to locale %s", (language, currency) => {
    expect(detectPricingCurrency({ timeZone: "Etc/UTC", languages: [language] })).toBe(currency);
  });
  it("honors an explicit country before device hints", () => {
    expect(detectPricingCurrency({ countryCode: "in", timeZone: "Europe/London", languages: ["en-US"] })).toBe("INR");
  });
  it("does not infer a country from a language alone or crash on invalid hints", () => {
    expect(detectPricingCurrency({ languages: ["en", "ja", "!!!"] })).toBe("USD");
    expect(detectPricingCurrency({ languages: ["bad_locale", "en-IN"] })).toBe("INR");
    expect(detectPricingCurrency({ countryCode: "ZZ", timeZone: "missing" })).toBe("USD");
    expect(detectPricingCurrency({ countryCode: "__proto__", timeZone: "__proto__" })).toBe("USD");
    expect(detectPricingCurrency({})).toBe("USD");
  });
});
