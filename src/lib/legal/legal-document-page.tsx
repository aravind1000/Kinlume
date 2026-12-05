import Link from "next/link";
import { NexusMark } from "@/components/nexus/brand";
import type { LegalDocument } from "./types";
import styles from "./legal-document-page.module.css";

function formatEffectiveDate(effectiveAt: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(effectiveAt));
}

export function LegalDocumentPage({ document }: { document: LegalDocument }) {
  return (
    <main className={styles.page} id="main-content">
      <div className={styles.shell} id="legal-top">
        <header className={styles.header}>
          <NexusMark href="/" />
          <Link className={styles.backLink} href="/help">Help &amp; privacy</Link>
        </header>

        <nav className={styles.documentNav} aria-label="Legal documents">
          <Link href="/privacy" aria-current={document.kind === "PRIVACY" ? "page" : undefined}>Privacy policy</Link>
          <Link href="/terms" aria-current={document.kind === "TERMS" ? "page" : undefined}>Terms of use</Link>
        </nav>
        <article className={styles.article}>
          <p className={styles.eyebrow}>Public legal document</p>
          <h1>{document.title}</h1>
          <p className={styles.lead}>{document.summary}</p>

          <div className={styles.metadata} aria-label="Document details">
            <span>Version {document.version}</span>
            <time dateTime={document.effectiveAt}>Effective {formatEffectiveDate(document.effectiveAt)}</time>
            <span className={styles.pending}>Counsel approval pending</span>
          </div>

          <details className={styles.contents}>
            <summary>On this page <span>{document.sections.length} sections</span></summary>
            <nav aria-label="Document sections"><ol>{document.sections.map((section, index) => <li key={section.heading}><a href={`#legal-section-${index + 1}`}>{section.heading}</a></li>)}</ol></nav>
          </details>
          {document.sections.map((section, index) => (
            <section className={styles.section} key={section.heading} id={`legal-section-${index + 1}`} aria-labelledby={`legal-heading-${index + 1}`}>
              <h2 id={`legal-heading-${index + 1}`}>{section.heading}</h2>
              {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              {section.bullets ? (
                <ul>
                  {section.bullets.map((item) => <li key={item}>{item}</li>)}
                </ul>
              ) : null}
            </section>
          ))}
          <footer className={styles.footer}><a href="#legal-top">Back to top</a><Link href="/help">Help &amp; privacy</Link><Link href="/settings?tab=privacy">Privacy controls</Link></footer>
        </article>
      </div>
    </main>
  );
}
