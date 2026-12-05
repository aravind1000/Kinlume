import type { Metadata } from "next";
import Link from "next/link";
import { LegalAcceptanceForm } from "@/components/nexus/legal-acceptance-form";
import { NexusMark } from "@/components/nexus/brand";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Review legal terms",
  description: "Review and accept the current Kinlume Terms of Use and Privacy Policy.",
};

export default function LegalAcceptancePage() {
  return (
    <main className={styles.page} id="main-content">
      <div className={styles.shell}>
        <header className={styles.header}><NexusMark href="/" /><Link href="/help">Need help?</Link></header>
        <div className={styles.card}>
          <LegalAcceptanceForm legalDocuments={{
            terms: {
              version: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
              effectiveAt: CURRENT_LEGAL_DOCUMENTS.TERMS.effectiveAt,
            },
            privacy: {
              version: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
              effectiveAt: CURRENT_LEGAL_DOCUMENTS.PRIVACY.effectiveAt,
            },
          }} />
        </div>
        <footer className={styles.footer}>You control your account, even if you choose not to continue.</footer>
      </div>
    </main>
  );
}
