import type { Metadata } from "next";
import { BillingExperience } from "@/components/nexus/billing-experience";

export const metadata: Metadata = { title: "Plans & billing" };
export default function BillingPage() { return <BillingExperience />; }
