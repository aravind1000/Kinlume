import type { Metadata } from "next";
import { HomeDashboard } from "@/components/nexus/home-dashboard";

export const metadata: Metadata = { title: "Home" };

export default function HomePage() {
  return <HomeDashboard />;
}

