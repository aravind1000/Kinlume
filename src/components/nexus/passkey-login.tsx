"use client";

import { useEffect, useRef, useState } from "react";
import { browserSupportsWebAuthn, startAuthentication, WebAuthnAbortService } from "@simplewebauthn/browser";
import { Fingerprint, LoaderCircle } from "lucide-react";
import { apiRequest } from "./api-client";
import { authenticationOptions, passkeyError } from "./passkeys-data";
import { Button } from "./ui";
import styles from "./passkeys.module.css";

export function PasskeyLogin({ disabled, onBusyChange, onSuccess }: { disabled: boolean; onBusyChange: (busy: boolean) => void; onSuccess: (payload: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (request.current) { request.current.abort(); WebAuthnAbortService.cancelCeremony(); request.current = null; } }; }, []);
  async function login() {
    if (request.current || disabled) return;
    if (!window.isSecureContext || !browserSupportsWebAuthn()) { setError("Passkeys require a supported browser on HTTPS or localhost. You can still use your password."); return; }
    const controller = new AbortController(); request.current = controller; setBusy(true); onBusyChange(true); setError("");
    let signedIn = false;
    try {
      const options = authenticationOptions(await apiRequest<unknown>("/api/auth/passkeys/login/options", { method: "POST", body: "{}", signal: controller.signal }));
      if (!mounted.current || controller.signal.aborted) return;
      const response = await startAuthentication({ optionsJSON: options });
      if (!mounted.current || controller.signal.aborted) return;
      const result = await apiRequest<unknown>("/api/auth/passkeys/login/verify", { method: "POST", body: JSON.stringify({ response }), signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      onSuccess(result); signedIn = true;
    } catch (failure) { if (mounted.current && !controller.signal.aborted) setError(passkeyError(failure)); }
    finally { if (mounted.current && request.current === controller) { request.current = null; if (!signedIn) { setBusy(false); onBusyChange(false); } } }
  }
  return <div className={styles.login}><Button type="button" variant="secondary" disabled={disabled || busy} onClick={() => void login()}>{busy ? <LoaderCircle className={styles.spin} size={17} aria-hidden="true" /> : <Fingerprint size={17} aria-hidden="true" />}{busy ? "Verifying passkey…" : "Sign in with a passkey"}</Button><p>Use a saved passkey with fingerprint, face, device PIN, or a security key. Add one in Settings after signing in.</p>{error ? <p role="alert" className={styles.error}>{error}</p> : null}</div>;
}
