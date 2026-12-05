import type { Metadata } from "next";
import { MatchDetail } from "@/components/nexus/match-detail";

export const metadata: Metadata = { title: "Match detail" };

export default async function MatchDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MatchDetail matchId={id} />;
}

