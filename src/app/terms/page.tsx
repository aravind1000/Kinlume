import type { Metadata } from "next";
import { CURRENT_TERMS } from "@/lib/legal";
import { LegalDocumentPage } from "@/lib/legal/legal-document-page";

export const metadata: Metadata = {
  title: "Terms of Use · Kinlume",
  description: "The current versioned Kinlume Terms of Use.",
};

export default function TermsPage() {
  return <LegalDocumentPage document={CURRENT_TERMS} />;
}
