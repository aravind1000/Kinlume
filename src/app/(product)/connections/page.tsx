import type { Metadata } from "next";
import { ConnectionsExperience } from "@/components/nexus/connections-experience";
export const metadata: Metadata = { title: "Connections" };
export default function ConnectionsPage() { return <ConnectionsExperience />; }
