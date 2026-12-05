import type { Metadata } from "next";
import { OpportunitiesExplorer } from "@/components/nexus/network-spaces";
import { redirect } from "next/navigation";
export const metadata: Metadata = { title: "Opportunities" };
export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; opportunity?: string | string[] }> }) {
  const params = await searchParams;
  if (typeof params.opportunity === "string" && params.opportunity) redirect(`/opportunities/${encodeURIComponent(params.opportunity)}`);
  const value = params.q;
  return <OpportunitiesExplorer initialQuery={typeof value === "string" ? value : ""} />;
}
