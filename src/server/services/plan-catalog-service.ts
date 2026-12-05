import { getPlanLimits, type ProductPlan } from "@/domain/plans";
import type { PricingCurrency } from "@/domain/plans/pricing";
import { getPaymentProvider, type PlanPrice } from "@/server/providers/payment";

export type PublicPlan = {
  code: ProductPlan;
  name: string;
  limits: ReturnType<typeof getPlanLimits>;
  price: PlanPrice | null;
  available: boolean;
  launchStatus: "AVAILABLE" | "UNAVAILABLE" | "COMING_SOON";
};

const planNames = { FREE: "Free", PRO: "Pro", ELITE: "Elite", BUSINESS: "Business" } as const;

export async function getPublicPlanCatalog(currency: PricingCurrency = "USD"): Promise<{ plans: PublicPlan[]; provider: string }> {
  const provider = getPaymentProvider();
  const plans = await Promise.all((Object.keys(planNames) as ProductPlan[]).map(async (code): Promise<PublicPlan> => {
    const base = { code, name: planNames[code], limits: getPlanLimits(code) };
    if (code === "FREE") return { ...base, price: null, available: true, launchStatus: "AVAILABLE" };
    try {
      const price = await provider.getPrice(code, { preferredCurrency: currency });
      const available = price !== null || provider.name === "mock";
      return { ...base, price, available, launchStatus: available ? "AVAILABLE" : "UNAVAILABLE" };
    } catch {
      return { ...base, price: null, available: false, launchStatus: "UNAVAILABLE" };
    }
  }));
  return { plans, provider: provider.name };
}
