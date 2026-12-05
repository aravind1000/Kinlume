import { z } from "zod";
import { PRICING_CURRENCIES, type PricingCurrency } from "@/domain/plans/pricing";
import { badRequest } from "@/lib/http/errors";

const currencySchema = z.enum(PRICING_CURRENCIES);

/** Only a display preference; this never selects a live checkout price. */
export function parsePlanCurrency(searchParams: URLSearchParams): PricingCurrency {
  const values = searchParams.getAll("currency");
  if (values.length === 0) return "USD";
  if (values.length !== 1) throw badRequest("Choose one supported pricing currency");
  const parsed = currencySchema.safeParse(values[0]);
  if (!parsed.success) throw badRequest("Choose a supported pricing currency");
  return parsed.data;
}
