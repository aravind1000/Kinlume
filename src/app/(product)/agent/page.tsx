import type { Metadata } from "next";
import { AgentExperience } from "@/components/nexus/agent-experience";
export const metadata: Metadata = { title: "Kinlume Agent" };
export default async function AgentPage({ searchParams }: { searchParams: Promise<{ prompt?: string | string[] }> }) {
  const { prompt } = await searchParams;
  const initialPrompt = (typeof prompt === "string" ? prompt : "").slice(0, 2000);
  return <AgentExperience key={initialPrompt} initialPrompt={initialPrompt} />;
}
