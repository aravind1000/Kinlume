import type { Metadata } from "next";
import { ConstellationList } from "@/components/nexus/constellations";
export const metadata: Metadata = { title: "Constellations" };
export default function ConstellationsPage() { return <ConstellationList />; }

