"use client";

import { FormEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Check, Eye, EyeOff, KeyRound, LoaderCircle, Mail, UserRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button } from "./ui";
import { PasskeyLogin } from "./passkey-login";
import styles from "./auth-forms.module.css";

type SubmitState = "idle" | "submitting" | "success";
type RegistrationMode = "closed" | "invitation-only" | "open";
type SignupFieldErrors = Partial<Record<"firstName" | "lastName" | "email" | "password", string>>;
type LegalDocumentSummary = { version: string; effectiveAt: string };
type RegistrationStatus = {
  mode: RegistrationMode;
  registrationAvailable: boolean;
  invitationRequired: boolean;
  legalDocuments: { terms: LegalDocumentSummary; privacy: LegalDocumentSummary };
};

const subscribeToHydration = () => () => undefined;

function useHydrated(): boolean {
  return useSyncExternalStore(subscribeToHydration, () => true, () => false);
}

function FieldError({ children, id }: { children?: string; id?: string }) {
  return children ? <p id={id} className="field-error" role="alert">{children}</p> : null;
}

function validationErrors(error: unknown): { fields: SignupFieldErrors; message: string } | null {
  if (!(error instanceof NexusApiError) || error.status !== 422 || typeof error.details !== "object" || error.details === null) return null;
  const details = error.details as Record<string, unknown>;
  const fields: SignupFieldErrors = {};
  const fieldErrors = typeof details.fieldErrors === "object" && details.fieldErrors !== null
    ? details.fieldErrors as Record<string, unknown> : {};
  for (const field of ["firstName", "lastName", "email", "password"] as const) {
    const messages = fieldErrors[field];
    if (Array.isArray(messages)) fields[field] = messages.find((message): message is string => typeof message === "string" && message.length > 0);
  }
  if (Object.values(fields).some(Boolean)) return { fields, message: "Check the highlighted fields and try again." };
  const labels: Record<string, string> = { referralCode: "Referral code", invitationCode: "Invitation", adultConfirmed: "Adult confirmation", termsVersion: "Terms of Use", privacyVersion: "Privacy Policy" };
  for (const [field, label] of Object.entries(labels)) {
    const messages = fieldErrors[field];
    const message = Array.isArray(messages) ? messages.find((value): value is string => typeof value === "string" && value.length > 0) : undefined;
    if (message) return { fields, message: `${label}: ${message}` };
  }
  const formMessage = Array.isArray(details.formErrors) ? details.formErrors.find((message): message is string => typeof message === "string" && message.length > 0) : undefined;
  return formMessage ? { fields, message: formMessage } : null;
}

function validateSignupIdentity({
  firstName,
  lastName,
  email,
  password,
}: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}): SignupFieldErrors {
  const errors: SignupFieldErrors = {};
  const normalizedFirstName = firstName.trim();
  const normalizedLastName = lastName.trim();
  const normalizedEmail = email.trim();

  if (!normalizedFirstName) errors.firstName = "Enter your first name.";
  else if (normalizedFirstName.length > 60) errors.firstName = "Use 60 characters or fewer.";

  if (!normalizedLastName) errors.lastName = "Enter your last name.";
  else if (normalizedLastName.length > 60) errors.lastName = "Use 60 characters or fewer.";

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    errors.email = "Enter a valid email address.";
  }

  if (
    password.length < 10
    || password.length > 128
    || !/[a-z]/.test(password)
    || !/[A-Z]/.test(password)
    || !/[0-9]/.test(password)
  ) {
    errors.password = "Use at least 10 characters with uppercase, lowercase, and a number.";
  }

  return errors;
}

function parseLegalDocumentSummary(value: unknown): LegalDocumentSummary | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "string" || !record.version || typeof record.effectiveAt !== "string") return null;
  const effectiveAt = new Date(record.effectiveAt);
  if (Number.isNaN(effectiveAt.getTime()) || effectiveAt.toISOString() !== record.effectiveAt) return null;
  return { version: record.version, effectiveAt: record.effectiveAt };
}

function parseRegistrationStatus(value: unknown): RegistrationStatus | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!(["closed", "invitation-only", "open"] as const).some((mode) => mode === record.mode)) return null;
  if (typeof record.registrationAvailable !== "boolean" || typeof record.invitationRequired !== "boolean") return null;
  if (
    (record.mode === "closed" && (record.registrationAvailable || record.invitationRequired))
    || (record.mode === "invitation-only" && !record.invitationRequired)
    || (record.mode === "open" && record.invitationRequired)
  ) return null;
  if (typeof record.legalDocuments !== "object" || record.legalDocuments === null) return null;
  const documents = record.legalDocuments as Record<string, unknown>;
  const terms = parseLegalDocumentSummary(documents.terms);
  const privacy = parseLegalDocumentSummary(documents.privacy);
  if (!terms || !privacy) return null;
  return {
    mode: record.mode as RegistrationMode,
    registrationAvailable: record.registrationAvailable,
    invitationRequired: record.invitationRequired,
    legalDocuments: { terms, privacy },
  };
}

function safeInternalPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  let decoded = value;
  for (let depth = 0; depth < 5; depth += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) break;
    decoded = next;
  }
  if (decoded.startsWith("//") || decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const destination = new URL(value, window.location.origin);
  if (destination.origin !== window.location.origin) return null;
  return `${destination.pathname}${destination.search}${destination.hash}`;
}

function PasswordField({
  value,
  onChange,
  label = "Password",
  autoComplete = "current-password",
  error,
  hintId,
  disabled = false
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  autoComplete?: string;
  error?: string;
  hintId?: string;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const errorId = useId();
  return (
    <label className="field">
      <span>{label}</span>
      <span className={`input-with-icon${error ? " has-error" : ""}`}>
        <KeyRound size={17} aria-hidden="true" />
        <input aria-label={label} type={visible ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} autoComplete={autoComplete} required minLength={autoComplete === "current-password" ? 1 : 10} maxLength={128} disabled={disabled} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : hintId} />
        <button type="button" onClick={() => setVisible((current) => !current)} aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} disabled={disabled}>
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </span>
      <FieldError id={errorId}>{error}</FieldError>
    </label>
  );
}

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState<SubmitState>("idle");
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<SignupFieldErrors>({});
  const hydrated = useHydrated();

  function completeLogin(result: unknown) {
    const record = typeof result === "object" && result !== null ? result as Record<string, unknown> : {};
    const user = typeof record.user === "object" && record.user !== null ? record.user as Record<string, unknown> : record;
    if (typeof user.legalAcceptanceCurrent !== "boolean" || typeof user.onboardingCompleted !== "boolean" || (typeof user.emailVerified !== "boolean" && typeof user.emailVerifiedAt !== "string" && user.emailVerifiedAt !== null)) throw new Error("Kinlume could not confirm your sign-in. Please try again.");
    setPassword("");
    const legalAcceptanceCurrent = user.legalAcceptanceCurrent === true;
    const onboardingCompleted = user.onboardingCompleted === true;
    const emailVerified = user.emailVerified === true || typeof user.emailVerifiedAt === "string";
    const safeNext = safeInternalPath(searchParams.get("next"));
    router.replace(
      !legalAcceptanceCurrent
        ? "/legal-acceptance"
          : !emailVerified
            ? "/verify-email"
            : !onboardingCompleted ? "/onboarding" : safeNext ?? "/home"
    );
    router.refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === "submitting" || passkeyBusy) return;
    const nextErrors: SignupFieldErrors = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) nextErrors.email = "Enter a valid email address.";
    if (!password) nextErrors.password = "Enter your password.";
    else if (password.length > 128) nextErrors.password = "Use 128 characters or fewer.";
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setError("Check the highlighted fields and try again.");
      return;
    }
    setState("submitting");
    setError("");
    try {
      const result = await apiRequest<unknown>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim().toLowerCase(), password })
      });
      completeLogin(result);
    } catch (requestError: unknown) {
      const validation = validationErrors(requestError);
      if (validation) setFieldErrors(validation.fields);
      setError(validation?.message ?? (requestError instanceof NexusApiError ? requestError.message : "We couldn't reach Kinlume. Check your connection and try again."));
      setState("idle");
    }
  }

  return (
    <form className="auth-form" onSubmit={submit} noValidate>
      {searchParams.get("verified") === "true" ? <div className="form-notice success"><Check size={16} /> Email verified. You can log in now.</div> : null}
      {searchParams.get("reset") === "true" ? <div className="form-notice success" role="status"><Check size={16} /> Password updated. Log in with your new password.</div> : null}
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <label className="field">
        <span>Email address</span>
        <span className={`input-with-icon${fieldErrors.email ? " has-error" : ""}`}><Mail size={17} /><input aria-label="Email address" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setFieldErrors((current) => ({ ...current, email: undefined })); }} autoComplete="email" placeholder="you@example.com" required disabled={!hydrated || passkeyBusy} aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "login-email-error" : undefined} /></span>
        <FieldError id="login-email-error">{fieldErrors.email}</FieldError>
      </label>
      <PasswordField value={password} onChange={(value) => { setPassword(value); setFieldErrors((current) => ({ ...current, password: undefined })); }} disabled={!hydrated || passkeyBusy} error={fieldErrors.password} />
      <div className="form-row">
        <Link href="/forgot-password">Forgot password?</Link>
      </div>
      <Button className="auth-submit" type="submit" disabled={!hydrated || state === "submitting" || passkeyBusy}>
        {state === "submitting" ? <><LoaderCircle className="spin" size={17} /> Connecting…</> : <>Enter Kinlume <ArrowRight size={16} /></>}
      </Button>
      <PasskeyLogin disabled={!hydrated || state === "submitting"} onBusyChange={setPasskeyBusy} onSuccess={completeLogin} />
      <p className="auth-switch">New to Kinlume? <Link href="/signup">Create your profile</Link></p>
    </form>
  );
}

export function SignupForm({ hasCapturedInvitation = false }: { hasCapturedInvitation?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [queryContext] = useState(() => ({
    referralCode: searchParams.has("ref") ? (searchParams.get("ref") ?? "").trim() : undefined,
  }));
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [state, setState] = useState<SubmitState>("idle");
  const [error, setError] = useState("");
  const [status, setStatus] = useState<RegistrationStatus | null>(null);
  const [statusState, setStatusState] = useState<"loading" | "ready" | "error">("loading");
  const [statusRefresh, setStatusRefresh] = useState(0);
  const [referralCode, setReferralCode] = useState(queryContext.referralCode);
  const [fieldErrors, setFieldErrors] = useState<SignupFieldErrors>({});
  const formRef = useRef<HTMLFormElement>(null);
  const submitPending = useRef(false);
  const focusError = useRef(false);
  const busy = state === "submitting";

  useEffect(() => {
    if (!focusError.current || busy) return;
    focusError.current = false;
    const invalidInput = formRef.current?.querySelector<HTMLElement>('input[aria-invalid="true"]');
    const errorSummary = formRef.current?.querySelector<HTMLElement>("[data-form-error]");
    (invalidInput ?? errorSummary)?.focus();
  }, [fieldErrors, error, busy]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    apiRequest<unknown>("/api/registration/status", { signal: controller.signal })
      .then((payload) => {
        if (!active) return;
        const parsed = parseRegistrationStatus(payload);
        if (!parsed) {
          setStatusState("error");
          setError("Registration availability could not be verified. Please retry.");
          return;
        }
        setStatus(parsed);
        setStatusState("ready");
      })
      .catch((requestError: unknown) => {
        if (!active || controller.signal.aborted) return;
        setStatusState("error");
        setError(requestError instanceof NexusApiError ? requestError.message : "Registration availability could not be verified. Please retry.");
      });
    return () => { active = false; controller.abort(); };
  }, [statusRefresh]);

  function continueWithoutReferral() {
    setReferralCode(undefined);
    const current = new URL(window.location.href);
    current.searchParams.delete("ref");
    window.history.replaceState(window.history.state, "", `${current.pathname}${current.search}${current.hash}`);
  }

  const strength = useMemo(() => {
    let score = 0;
    if (password.length >= 10) score += 1;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
    if (/\d/.test(password)) score += 1;
    if (/[^\w\s]/.test(password)) score += 1;
    return score;
  }, [password]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitPending.current) return;
    focusError.current = true;
    if (statusState !== "ready" || !status) {
      setError("Registration availability could not be verified. Please retry.");
      return;
    }
    if (!status.registrationAvailable) {
      setError("New registrations are not available right now.");
      return;
    }
    if (status.invitationRequired && !hasCapturedInvitation) {
      setError("A launch invitation is required to create an account right now.");
      return;
    }
    if (!adultConfirmed) {
      setError("Confirm that you are at least 18 years old to continue.");
      return;
    }
    if (!acceptedLegal) {
      setError("Accept the current Terms of Use and Privacy Policy to continue.");
      return;
    }
    const nextFieldErrors = validateSignupIdentity({ firstName, lastName, email, password });
    setFieldErrors(nextFieldErrors);
    if (Object.keys(nextFieldErrors).length > 0) {
      setError("Check the highlighted fields and try again.");
      return;
    }
    setState("submitting");
    submitPending.current = true;
    focusError.current = false;
    setError("");
    try {
      await apiRequest<{ verificationEmailQueued: true }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim().toLowerCase(),
          password,
          adultConfirmed: true,
          termsVersion: status.legalDocuments.terms.version,
          privacyVersion: status.legalDocuments.privacy.version,
          ...(referralCode !== undefined ? { referralCode } : {}),
        })
      });
      router.replace("/verify-email");
      router.refresh();
    } catch (requestError: unknown) {
      submitPending.current = false;
      focusError.current = true;
      const validation = validationErrors(requestError);
      if (validation) setFieldErrors(validation.fields);
      setError(validation?.message ?? (requestError instanceof NexusApiError ? requestError.message : "We couldn't create your account. Please try again."));
      setState("idle");
    }
  }

  return (
    <form ref={formRef} className={`auth-form ${styles.signupForm}`} onSubmit={submit} noValidate aria-label="Create your Kinlume account" aria-busy={busy}>
      {referralCode !== undefined ? <div className={`form-notice ${styles.contextNotice}`} role="status">Referral code will be checked when you create your account. <button className={styles.inlineAction} type="button" onClick={continueWithoutReferral} disabled={busy}>Continue without a referral</button>.</div> : null}
      {hasCapturedInvitation ? <div className={`form-notice ${styles.contextNotice}`} role="status">Your invitation will be checked securely when you create your account.</div> : null}
      {statusState === "loading" ? <div className="form-notice" role="status">Checking launch availability…</div> : null}
      {statusState === "ready" && status && !status.registrationAvailable ? <div className="form-notice error" role="alert">New registrations are not available right now.</div> : null}
      {statusState === "ready" && status?.invitationRequired && !hasCapturedInvitation ? <div className="form-notice error" role="alert">A launch invitation is required to create an account right now.</div> : null}
      {error ? <div className="form-notice error" role="alert" data-form-error tabIndex={-1}>{error}</div> : null}
      {statusState === "error" ? <Button type="button" variant="secondary" onClick={() => { setStatusState("loading"); setStatus(null); setError(""); setStatusRefresh((value) => value + 1); }}>Retry availability check</Button> : null}
      <div className="field-pair">
        <label className="field"><span>First name</span><span className={`input-with-icon${fieldErrors.firstName ? " has-error" : ""}`}><UserRound size={17} aria-hidden="true" /><input aria-label="First name" value={firstName} onChange={(event) => { setFirstName(event.target.value); setFieldErrors((current) => ({ ...current, firstName: undefined })); }} autoComplete="given-name" required maxLength={60} disabled={busy} aria-invalid={Boolean(fieldErrors.firstName)} aria-describedby={fieldErrors.firstName ? "signup-first-name-error" : undefined} /></span><FieldError id="signup-first-name-error">{fieldErrors.firstName}</FieldError></label>
        <label className="field"><span>Last name</span><span className={`input-with-icon${fieldErrors.lastName ? " has-error" : ""}`}><UserRound size={17} aria-hidden="true" /><input aria-label="Last name" value={lastName} onChange={(event) => { setLastName(event.target.value); setFieldErrors((current) => ({ ...current, lastName: undefined })); }} autoComplete="family-name" required maxLength={60} disabled={busy} aria-invalid={Boolean(fieldErrors.lastName)} aria-describedby={fieldErrors.lastName ? "signup-last-name-error" : undefined} /></span><FieldError id="signup-last-name-error">{fieldErrors.lastName}</FieldError></label>
      </div>
      <label className="field"><span>Email address</span><span className={`input-with-icon${fieldErrors.email ? " has-error" : ""}`}><Mail size={17} aria-hidden="true" /><input aria-label="Email address" type="email" value={email} onChange={(event) => { setEmail(event.target.value); setFieldErrors((current) => ({ ...current, email: undefined })); }} autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" required disabled={busy} aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "signup-email-error" : undefined} /></span><FieldError id="signup-email-error">{fieldErrors.email}</FieldError></label>
      <PasswordField value={password} onChange={(value) => { setPassword(value); setFieldErrors((current) => ({ ...current, password: undefined })); }} label="Create password" autoComplete="new-password" error={fieldErrors.password} hintId="signup-password-requirements" disabled={busy} />
      <ul id="signup-password-requirements" className={styles.requirements} aria-label="Password requirements">
        {[
          { label: "10–128 characters", met: password.length >= 10 && password.length <= 128 },
          { label: "Uppercase & lowercase", met: /[A-Z]/.test(password) && /[a-z]/.test(password) },
          { label: "At least one number", met: /\d/.test(password) },
        ].map(({ label, met }) => <li key={label} data-met={met}><Check size={12} aria-hidden="true" /><span>{label}<span className={styles.srOnly}>{met ? ": met" : ": not yet met"}</span></span></li>)}
      </ul>
      {password ? (
        <div className="password-strength" role="status" aria-label={`Password strength ${strength} of 4`}>
          <span>{[1, 2, 3, 4].map((level) => <i className={strength >= level ? "filled" : ""} key={level} />)}</span>
          <small>{password.length < 10 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) ? "Meet all three requirements to continue." : strength < 4 ? "Requirements met. A symbol adds variety." : "Strong password"}</small>
        </div>
      ) : null}
      <fieldset className={styles.consent} disabled={busy}>
      <legend>Before you continue</legend>
      <label className="checkbox-field terms-checkbox"><input type="checkbox" checked={adultConfirmed} onChange={(event) => setAdultConfirmed(event.target.checked)} /><span>I confirm that I am at least 18 years old and legally able to create this account.</span></label>
      <label className="checkbox-field terms-checkbox"><input type="checkbox" checked={acceptedLegal} onChange={(event) => setAcceptedLegal(event.target.checked)} /><span>I accept the current <Link href="/terms" target="_blank" rel="noreferrer">Terms of Use</Link>{status ? <> (version {status.legalDocuments.terms.version})</> : null} and <Link href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</Link>{status ? <> (version {status.legalDocuments.privacy.version})</> : null}.</span></label>
      </fieldset>
      <Button className="auth-submit" type="submit" disabled={state === "submitting" || statusState !== "ready" || !status?.registrationAvailable || Boolean(status?.invitationRequired && !hasCapturedInvitation) || !adultConfirmed || !acceptedLegal}>
        {state === "submitting" ? <><LoaderCircle className="spin" size={17} /> Creating your Kinlume…</> : statusState === "loading" ? <>Checking availability…</> : <>Start discovering <ArrowRight size={16} /></>}
      </Button>
      <p className="auth-switch">Already have an account? <Link href="/login">Log in</Link></p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<SubmitState>("idle");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState("submitting");
    setError("");
    try {
      await apiRequest<unknown>("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email: email.trim().toLowerCase() }) });
      setState("success");
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "We couldn't send the reset email. Please try again.");
      setState("idle");
    }
  }

  if (state === "success") {
    return <div className="auth-success"><span><Mail size={22} /></span><h2>Check your inbox</h2><p>If an account exists for <strong>{email}</strong>, a secure reset link is on its way.</p><Link className="button button-secondary" href="/login">Back to login</Link></div>;
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <label className="field"><span>Email address</span><span className="input-with-icon"><Mail size={17} /><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" placeholder="you@example.com" required /></span></label>
      <Button className="auth-submit" type="submit" disabled={state === "submitting"}>{state === "submitting" ? <><LoaderCircle className="spin" size={17} /> Sending…</> : <>Send reset link <ArrowRight size={16} /></>}</Button>
      <p className="auth-switch"><Link href="/login">Return to login</Link></p>
    </form>
  );
}

export function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [state, setState] = useState<SubmitState>("idle");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirm) {
      setError("The passwords do not match.");
      return;
    }
    const token = searchParams.get("token");
    if (!token) {
      setError("This reset link is incomplete. Request a new one.");
      return;
    }
    setState("submitting");
    try {
      await apiRequest<unknown>("/api/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password }) });
      router.replace("/login?reset=true");
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "We couldn't reset your password.");
      setState("idle");
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <PasswordField value={password} onChange={setPassword} label="New password" autoComplete="new-password" />
      <PasswordField value={confirm} onChange={setConfirm} label="Confirm password" autoComplete="new-password" />
      <p className="auth-switch">Resetting your password also revokes existing passkeys and signs out other sessions. Add a new passkey in Settings after signing in again.</p>
      <Button className="auth-submit" type="submit" disabled={state === "submitting"}>{state === "submitting" ? <><LoaderCircle className="spin" size={17} /> Updating…</> : <>Update password <ArrowRight size={16} /></>}</Button>
    </form>
  );
}
