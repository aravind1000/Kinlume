import type { Metadata } from "next";
import { Suspense } from "react";
import { SafetyReport } from "@/components/nexus/safety-report";
export const metadata: Metadata = { title: "Report a safety issue" };
export default function ReportPage() { return <Suspense fallback={<div className="card">Loading report form…</div>}><SafetyReport /></Suspense>; }

