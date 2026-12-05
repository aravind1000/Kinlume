import type { Metadata } from "next";
import { FeedExperience } from "@/components/nexus/feed-experience";
import { FEED_VIEWS, type FeedView } from "@/domain/feed";

export const metadata: Metadata = { title: "Feed · Signals" };

export default async function FeedPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view } = await searchParams;
  const selected = FEED_VIEWS.includes(view as FeedView) ? view as FeedView : "all";
  return <FeedExperience key={selected} initialView={selected} />;
}
