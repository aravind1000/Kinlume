import type { Metadata } from "next";
import { DiscoveryExplorer } from "@/components/nexus/discovery-explorer";

export const metadata: Metadata = { title: "Matches" };

export default async function MatchesPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const view = (await searchParams).view === "saved" ? "saved" : "recommended";
  return <DiscoveryExplorer matchesOnly initialView={view} key={view} />;
}
