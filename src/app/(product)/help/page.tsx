import type { Metadata } from "next";
import { HelpExperience } from "@/components/nexus/help-experience";

export const metadata: Metadata = { title: "Help & privacy" };

export default function HelpPage() {
  return <HelpExperience />;
}
