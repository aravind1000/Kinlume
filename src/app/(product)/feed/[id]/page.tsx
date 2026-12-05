import type { Metadata } from "next";
import { FeedExperience } from "@/components/nexus/feed-experience";

export const metadata: Metadata = { title: "Signal" };

export default async function SignalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FeedExperience postId={id} />;
}
