import type { Metadata } from "next";
import { DiscoveryExplorer } from "@/components/nexus/discovery-explorer";

export const metadata: Metadata = { title: "Discover" };

export default async function DiscoverPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const view = (await searchParams).view === "saved" ? "saved" : "recommended";
  return <DiscoveryExplorer initialView={view} key={view} />;
}
