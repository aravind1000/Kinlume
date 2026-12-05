import type { Metadata } from "next";
import { MessagesWorkspace } from "@/components/nexus/messages-workspace";
export const metadata: Metadata = { title: "Conversation" };
export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <MessagesWorkspace initialConversationId={id} />; }

