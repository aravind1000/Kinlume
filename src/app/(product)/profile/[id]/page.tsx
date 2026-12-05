import type { Metadata } from "next";
import { PublicProfile } from "@/components/nexus/public-profile";

export const metadata: Metadata = { title: "Member profile" };

export default async function PublicProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PublicProfile userId={id} />;
}
