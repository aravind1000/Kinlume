import type { Metadata } from "next";
import { JourneysExperience } from "@/components/nexus/journeys-experience";

export const metadata: Metadata = { title: "Journeys" };

export default function JourneysPage() { return <JourneysExperience />; }
