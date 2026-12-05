import type { Metadata } from "next";
import { EventsExplorer } from "@/components/nexus/network-spaces";
export const metadata: Metadata = { title: "Events" };
export default function EventsPage() { return <EventsExplorer />; }

