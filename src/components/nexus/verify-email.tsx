"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, Check, LoaderCircle, LogOut, Mail, MailCheck, RefreshCw, ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button } from "./ui";
import { getRequiredMemberPath } from "@/lib/auth/access-policy";
import { NexusMark } from "./brand";
import styles from "./verify-email.module.css";

type VerificationState = "pending" | "verifying" | "success" | "error";
type ResendResult = { accepted?: boolean; developmentToken?: string };
type VerificationNextPath = "/home" | "/onboarding" | "/legal-acceptance" | "/verify-email" | "/login?verified=true";

function routeAfterVerification(payload: unknown): VerificationNextPath {
  if (typeof payload !== "object" || payload === null) return "/login?verified=true";
  const root = payload as Record<string, unknown>;
  const user = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : null;
  if (root.authenticated !== true || !user) return "/login?verified=true";
  const requiredPath = getRequiredMemberPath({
    legalAcceptanceCurrent: user.legalAcceptanceCurrent === true,
    emailVerified: user.emailVerified === true || typeof user.emailVerifiedAt === "string",
    onboardingCompleted: user.onboardingCompleted === true,
  });
  return requiredPath === "/login" ? "/login?verified=true" : requiredPath ?? "/home";
}

export function VerifyEmail({ canResend = true }: { canResend?: boolean }) {
  const { replace, refresh } = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const [state, setState] = useState<VerificationState>(() => token ? "verifying" : "pending");
  const [message, setMessage] = useState(() => searchParams.get("delivery") === "failed" ? "Your account was created, but the verification email could not be sent. Use Resend verification email to try again." : "");
  const [nextPath, setNextPath] = useState<VerificationNextPath>("/login?verified=true");
  const [resending, setResending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [resendFailed, setResendFailed] = useState(() => searchParams.get("delivery") === "failed");
  const [developmentToken, setDevelopmentToken] = useState("");
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [secondsRemaining, setSecondsRemaining] = useState(0);
  const actionInFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!cooldownUntil) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setSecondsRemaining(remaining);
      if (!remaining) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  function beginCooldown(milliseconds: number) {
    setCooldownUntil(Date.now() + milliseconds);
    setSecondsRemaining(Math.ceil(milliseconds / 1000));
  }

  useEffect(() => {
    if (!token) return;
    let active = true;
    let redirectTimer: number | undefined;

    // Deferring one task lets React Strict Mode cancel its development-only
    // probe effect before the one-time token can be consumed twice.
    const verificationTimer = window.setTimeout(() => {
      apiRequest<unknown>("/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) })
        .then(async (result) => {
          if (!active) return;
          if (typeof result !== "object" || result === null || !("verified" in result) || result.verified !== true) {
            throw new Error("Unexpected verification response");
          }
          let destination: VerificationNextPath = "/login?verified=true";
          try {
            const sessionPayload = await apiRequest<unknown>("/api/auth/session");
            destination = routeAfterVerification(sessionPayload);
          } catch {
            // Verification links may be opened in a different browser without the signup session.
          }
          if (!active) return;
          setNextPath(destination);
          setState("success");
          redirectTimer = window.setTimeout(() => replace(destination), 1800);
        })
        .catch((requestError: unknown) => {
          if (!active) return;
          setMessage(requestError instanceof NexusApiError ? requestError.message : "Kinlume could not verify this email link.");
          setState("error");
        });
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(verificationTimer);
      if (redirectTimer) window.clearTimeout(redirectTimer);
    };
  }, [replace, token]);

  async function resend() {
    if (!canResend || actionInFlight.current || Date.now() < cooldownUntil) return;
    actionInFlight.current = true;
    setResending(true);
    setMessage("");
    setDevelopmentToken("");
    setResendFailed(false);
    try {
      const result = await apiRequest<ResendResult>("/api/auth/resend-verification", { method: "POST" });
      if (!mounted.current) return;
      if (result.accepted !== true) throw new Error("Unexpected verification response");
      setMessage("A fresh verification email has been requested. Check your inbox and spam folder.");
      if (typeof result.developmentToken === "string") setDevelopmentToken(result.developmentToken);
      setState("pending");
      // A short client cooldown avoids spending the server's three hourly resend attempts by accident.
      beginCooldown(60_000);
    } catch (requestError: unknown) {
      if (!mounted.current) return;
      setResendFailed(true);
      setMessage(requestError instanceof NexusApiError ? requestError.message : "Kinlume could not send a new verification email.");
      if (requestError instanceof NexusApiError && requestError.retryAfterMs) beginCooldown(requestError.retryAfterMs);
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setResending(false);
    }
  }

  async function checkVerification() {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setChecking(true);
    setMessage("");
    setResendFailed(false);
    try {
      const payload = await apiRequest<unknown>("/api/auth/session");
      if (!mounted.current) return;
      const destination = routeAfterVerification(payload);
      if (destination === "/verify-email") {
        setMessage("Your email is not verified yet. Open the latest link in your inbox, then check again.");
      } else {
        // A session check alone is not proof that the email was verified.
        replace(destination === "/login?verified=true" ? "/login" : destination);
      }
    } catch (requestError: unknown) {
      if (!mounted.current) return;
      setResendFailed(true);
      setMessage(requestError instanceof NexusApiError ? requestError.message : "We could not check your verification. Please try again.");
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setChecking(false);
    }
  }

  async function useAnotherAccount() {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setSigningOut(true);
    setResendFailed(false);
    setMessage("");
    try {
      await apiRequest<unknown>("/api/auth/logout", { method: "POST" });
      if (!mounted.current) return;
      replace("/login");
      refresh();
    } catch (requestError: unknown) {
      if (!mounted.current) return;
      setResendFailed(true);
      setMessage(requestError instanceof NexusApiError ? requestError.message : "Sign out could not be completed. Please try again.");
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setSigningOut(false);
    }
  }

  const resendLabel = resending ? "Sending…" : secondsRemaining > 0 ? `Resend in ${secondsRemaining}s` : "Resend verification email";
  const resendButton = canResend ? <Button type="button" onClick={resend} disabled={resending || checking || signingOut || secondsRemaining > 0} aria-describedby={secondsRemaining > 0 ? "verification-cooldown" : undefined}>
    {resending ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />} {resendLabel}
  </Button> : null;

  return (
    <main className={styles.page} id="main-content">
      <div className={styles.shell}>
        <header className={styles.header}><NexusMark href="/" /><Link href="/help">Need help?</Link></header>
      <section className={styles.card} aria-labelledby="verification-title" aria-busy={state === "verifying"}>
        <div className={styles.step}><ShieldCheck size={15} aria-hidden="true" /> Account verification</div>
        {state === "pending" ? (
          <>
            <span className={styles.icon}><Mail size={23} aria-hidden="true" /></span>
            <h1 id="verification-title">Verify your email.</h1>
            <p>Open the verification link in your inbox to continue. A verified address helps keep your connections and conversations safe.</p>
            <div className={styles.tip}><strong>Can’t find the email?</strong><span>Check spam or junk, and use the most recent verification link. Email delivery can take a few minutes.</span></div>
            {message ? <div className={`form-notice ${resendFailed ? "error" : "success"}`} role={resendFailed ? "alert" : "status"}>{resendFailed ? <AlertTriangle size={16} /> : <MailCheck size={16} />} {message}</div> : null}
            <div className={styles.actions}>
              {resendButton}
              <Button type="button" variant="secondary" onClick={checkVerification} disabled={checking || resending || signingOut}>{checking ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />} I’ve already verified</Button>
            </div>
          </>
        ) : null}

        {state === "verifying" ? <><span className={styles.icon}><LoaderCircle className="spin" size={23} aria-hidden="true" /></span><h1 id="verification-title">Confirming it’s you…</h1><p role="status">This usually takes only a moment. Keep this page open.</p></> : null}

        {state === "success" ? <><span className={`${styles.icon} ${styles.success}`}><Check size={23} aria-hidden="true" /></span><h1 id="verification-title">Your email is verified.</h1><p role="status">The address linked to this verification link is confirmed. You’ll continue {nextPath === "/home" ? "to your home" : nextPath === "/onboarding" ? "to profile setup" : nextPath === "/legal-acceptance" ? "to review the current legal terms" : nextPath === "/verify-email" ? "to verify the account currently signed in" : "to sign in"} automatically.</p><Link href={nextPath} className="button button-primary"><MailCheck size={16} aria-hidden="true" /> Continue now <ArrowRight size={16} aria-hidden="true" /></Link></> : null}

        {state === "error" ? <><span className={`${styles.icon} ${styles.error}`}><AlertTriangle size={23} aria-hidden="true" /></span><h1 id="verification-title">We couldn’t verify this link.</h1><p role="alert">{message || "It may have expired or already been used."}</p><div className={styles.tip}><strong>Get back on track</strong><span>{canResend ? "Request a fresh link below, then open the most recent email." : "Sign in to the account you want to verify to request a fresh link."}</span></div><div className={styles.actions}>{resendButton}{!canResend ? <Link href="/login" className="button button-secondary">Return to login</Link> : null}</div></> : null}
        {secondsRemaining > 0 ? <small id="verification-cooldown">Please wait before requesting another email. This helps avoid duplicate links.</small> : null}
        {developmentToken ? <Link className={styles.localLink} href={`/verify-email?token=${encodeURIComponent(developmentToken)}`}>Open local development link</Link> : null}
        {canResend && (state === "pending" || state === "error") ? <div className={styles.switchAccount}><span>Signed in to the wrong account?</span><Button type="button" variant="quiet" onClick={useAnotherAccount} disabled={resending || checking || signingOut}>{signingOut ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <LogOut size={15} aria-hidden="true" />} {signingOut ? "Signing out…" : "Use another account"}</Button></div> : null}
      </section>
      <footer className={styles.footer}><span>Your account. Your connections.</span><div><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></div></footer>
      </div>
    </main>
  );
}
