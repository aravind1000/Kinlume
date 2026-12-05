import type { Metadata } from "next";
import { ConstellationDetail } from "@/components/nexus/constellation-collaboration";
export const metadata: Metadata = { title: "Constellation" };
export default async function ConstellationPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <ConstellationDetail constellationId={id} />; }
