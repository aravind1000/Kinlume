import type { Metadata } from "next";
import { MarketingPage } from "@/components/nexus/marketing-page";

export const metadata: Metadata = {
  title: "Kinlume — Meet the people you didn't know you needed",
  description: "Kinlume is an AI-native network for meaningful people, opportunities, and collaborations."
};

export default function LandingPage() {
  return <MarketingPage />;
}
