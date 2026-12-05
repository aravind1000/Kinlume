import type { Metadata } from "next";
import { JourneyDetail } from "@/components/nexus/journey-detail";

export const metadata: Metadata = { title: "Journey" };
export default async function JourneyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <JourneyDetail journeyId={id} />;
}
