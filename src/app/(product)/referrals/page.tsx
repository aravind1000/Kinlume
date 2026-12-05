import type { Metadata } from "next";
import { ReferralExperience } from "@/components/nexus/referral-experience";

export const metadata: Metadata = { title: "Referrals" };

export default function ReferralsPage() {
  return <ReferralExperience />;
}
