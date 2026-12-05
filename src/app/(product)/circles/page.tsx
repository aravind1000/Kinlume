import type { Metadata } from "next";
import { CirclesExplorer } from "@/components/nexus/network-spaces";
export const metadata: Metadata = { title: "Circles" };
export default function CirclesPage() { return <CirclesExplorer />; }

