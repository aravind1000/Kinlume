import type { Metadata } from "next";
import { Suspense } from "react";
import { SearchExperience } from "@/components/nexus/account-surfaces";
export const metadata: Metadata = { title: "Search" };
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  return <Suspense fallback={<div className="card">Loading search…</div>}><SearchExperience key={q ?? ""} /></Suspense>;
}
