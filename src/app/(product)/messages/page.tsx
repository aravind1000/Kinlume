import type { Metadata } from "next";
import { MessagesWorkspace } from "@/components/nexus/messages-workspace";

export const metadata: Metadata = { title: "Messages" };

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ conversation?: string | string[]; "anonymous-introduction"?: string | string[] }> }) {
  const resolved = await searchParams;
  const conversationId = typeof resolved.conversation === "string" ? resolved.conversation : "";
  const anonymousIntroductionId = typeof resolved["anonymous-introduction"] === "string" ? resolved["anonymous-introduction"] : "";
  return <MessagesWorkspace
    key={`${conversationId}:${anonymousIntroductionId}`}
    initialConversationId={conversationId}
    initialAnonymousIntroductionId={anonymousIntroductionId}
  />;
}
