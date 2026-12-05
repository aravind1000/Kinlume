import type { Metadata } from "next";
import { AppealForm } from "@/components/nexus/appeal-form";

export const metadata: Metadata = { title: "Appeal a moderation action" };

export default function AppealPage() {
  return <main className="auth-page"><section className="auth-card auth-card-compact"><div className="auth-heading"><span>Independent safety review</span><h1>Appeal a moderation action.</h1><p>Explain what should be reconsidered. Kinlume records the outcome without exposing private evidence in this page or its URL.</p></div><AppealForm /></section></main>;
}
