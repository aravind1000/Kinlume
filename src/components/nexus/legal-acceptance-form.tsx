"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ExternalLink, FileText, LoaderCircle, LogOut, ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { AccountSecurity } from "./account-security";
import { Button } from "./ui";
import styles from "./legal-acceptance-form.module.css";

type LegalDocumentSummary = Readonly<{ version: string; effectiveAt: string }>;

export type LegalAcceptanceDocuments = Readonly<{
  terms: LegalDocumentSummary;
  privacy: LegalDocumentSummary;
}>;

const ACCEPTANCE_NEXT_PATHS = ["/verify-email", "/onboarding", "/home"] as const;

function formatEffectiveDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value));
}

function acceptedNextPath(value: unknown): (typeof ACCEPTANCE_NEXT_PATHS)[number] | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.accepted !== true || typeof record.nextPath !== "string") return null;
  return ACCEPTANCE_NEXT_PATHS.find((path) => path === record.nextPath) ?? null;
}

export function LegalAcceptanceForm({ legalDocuments }: { legalDocuments: LegalAcceptanceDocuments }) {
  const router = useRouter();
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [busy, setBusy] = useState<"" | "accept" | "logout">("");
  const [error, setError] = useState("");
  const actionInFlight = useRef(false);

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (actionInFlight.current) return;
    if (!adultConfirmed) {
      setError("Confirm that you are at least 18 years old to continue.");
      return;
    }
    if (!acceptedLegal) {
      setError("Accept the current Terms of Use and Privacy Policy to continue.");
      return;
    }

    actionInFlight.current = true;
    setBusy("accept");
    setError("");
    try {
      const result = await apiRequest<unknown>("/api/legal/accept", {
        method: "POST",
        body: JSON.stringify({
          adultConfirmed: true,
          termsVersion: legalDocuments.terms.version,
          privacyVersion: legalDocuments.privacy.version,
        }),
      });
      const nextPath = acceptedNextPath(result);
      if (!nextPath) throw new Error("Kinlume returned an unexpected response. Refresh before trying again.");
      router.replace(nextPath);
      router.refresh();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError || requestError instanceof Error
        ? requestError.message
        : "Legal acceptance could not be saved. Please try again.");
      setBusy("");
      actionInFlight.current = false;
    }
  }

  async function logout() {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy("logout");
    setError("");
    try {
      await apiRequest<unknown>("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Sign out could not be completed. Please try again.");
      setBusy("");
      actionInFlight.current = false;
    }
  }

  return (
    <div className={styles.surface}>
      <header className={styles.intro}>
        <span className={styles.eyebrow}><ShieldCheck size={15} aria-hidden="true" /> Your choices, recorded clearly</span>
        <h1>Review and continue.</h1>
        <p>Review the current terms before continuing to Kinlume. Nothing is accepted until you confirm below.</p>
      </header>

      <form className={styles.form} aria-label="Accept current legal documents" onSubmit={accept} noValidate>
        <div className={styles.documentGrid}>
          <Link className={styles.documentCard} href="/terms" target="_blank" rel="noreferrer">
            <strong><FileText size={16} aria-hidden="true" /> Terms of Use <ExternalLink size={13} aria-hidden="true" /></strong>
            <span>Version {legalDocuments.terms.version}</span>
            <time dateTime={legalDocuments.terms.effectiveAt}>Effective {formatEffectiveDate(legalDocuments.terms.effectiveAt)}</time>
          </Link>
          <Link className={styles.documentCard} href="/privacy" target="_blank" rel="noreferrer">
            <strong><ShieldCheck size={16} aria-hidden="true" /> Privacy Policy <ExternalLink size={13} aria-hidden="true" /></strong>
            <span>Version {legalDocuments.privacy.version}</span>
            <time dateTime={legalDocuments.privacy.effectiveAt}>Effective {formatEffectiveDate(legalDocuments.privacy.effectiveAt)}</time>
          </Link>
        </div>
        <p className={styles.documentHelp}>Documents open in a new tab so you can keep your place.</p>

        <label className={`checkbox-field ${styles.consent}`}>
          <input type="checkbox" checked={adultConfirmed} disabled={Boolean(busy)} onChange={(event) => setAdultConfirmed(event.target.checked)} />
          <span>I confirm that I am at least 18 years old and legally able to use Kinlume.</span>
        </label>
        <label className={`checkbox-field ${styles.consent}`}>
          <input type="checkbox" checked={acceptedLegal} disabled={Boolean(busy)} onChange={(event) => setAcceptedLegal(event.target.checked)} />
          <span>I accept the current Terms of Use and Privacy Policy shown above.</span>
        </label>
        {error ? <div className="form-notice error" role="alert">{error}</div> : null}
        <div className={styles.actions}>
          <Button type="submit" disabled={Boolean(busy) || !adultConfirmed || !acceptedLegal}>
            {busy === "accept" ? <><LoaderCircle className="spin" size={16} /> Saving acceptance…</> : <>Accept and continue <ArrowRight size={16} /></>}
          </Button>
          <Button type="button" variant="quiet" onClick={logout} disabled={Boolean(busy)}>
            {busy === "logout" ? <><LoaderCircle className="spin" size={16} /> Signing out…</> : <><LogOut size={16} /> Sign out</>}
          </Button>
        </div>
      </form>

      <details className={styles.exitPanel}>
        <summary>Account access and exit options</summary>
        <div className={styles.exitContent}>
          <p>You can change your password, download your data, or permanently delete your account without accepting new legal terms.</p>
          <AccountSecurity />
        </div>
      </details>
    </div>
  );
}
