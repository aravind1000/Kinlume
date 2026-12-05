import type { Metadata } from "next";
import { HumanCompiler } from "@/components/nexus/agent-experience";
export const metadata: Metadata = { title: "Human Compiler" };
export default async function CompilerPage({ searchParams }: { searchParams: Promise<{ objective?: string | string[] }> }) {
  const { objective } = await searchParams;
  const initialObjective = (typeof objective === "string" ? objective : "").slice(0, 4000);
  return <HumanCompiler key={initialObjective} initialObjective={initialObjective} />;
}
