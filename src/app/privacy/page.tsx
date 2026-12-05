import type { Metadata } from "next";
import { CURRENT_PRIVACY } from "@/lib/legal";
import { LegalDocumentPage } from "@/lib/legal/legal-document-page";

export const metadata: Metadata = {
  title: "Privacy Policy · Kinlume",
  description: "The current versioned Kinlume Privacy Policy.",
};

export default function PrivacyPage() {
  return <LegalDocumentPage document={CURRENT_PRIVACY} />;
}
