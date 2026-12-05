import type { Metadata } from "next";
import { CircleDetail } from "@/components/nexus/circle-discussions";
export const metadata: Metadata = { title: "Circle" };
export default async function CirclePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ post?: string | string[] }> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const postId = typeof query.post === "string" && query.post.length <= 191 ? query.post : undefined;
  return <CircleDetail circleId={id} postId={postId} />;
}
