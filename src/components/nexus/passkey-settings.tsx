"use client";

import { useEffect, useId, useRef, useState } from "react";
import { browserSupportsWebAuthn, startRegistration, WebAuthnAbortService } from "@simplewebauthn/browser";
import { Fingerprint, KeyRound, LoaderCircle, Trash2 } from "lucide-react";
import { apiRequest } from "./api-client";
import { passkeyError, passkeySchema, passkeysSchema, registrationOptions, type SavedPasskey } from "./passkeys-data";
import { Button } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import styles from "./passkeys.module.css";

export function PasskeySettings({ currentPassword, disabled, onBusyChange, onPasswordUsed }: { currentPassword: string; disabled: boolean; onBusyChange: (busy: boolean) => void; onPasswordUsed: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [passkeys, setPasskeys] = useState<SavedPasskey[]>([]);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<"register" | "remove" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [remove, setRemove] = useState<SavedPasskey | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (request.current) { request.current.abort(); WebAuthnAbortService.cancelCeremony(); request.current = null; } }; }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    apiRequest<unknown>("/api/auth/passkeys", { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      const result = passkeysSchema.safeParse(payload);
      if (!result.success) throw new Error("Kinlume could not load your saved passkeys. Please retry.");
      setPasskeys(result.data.passkeys); setLoaded(true); setLoading(false);
    }).catch((failure) => { if (!controller.signal.aborted) { setError(passkeyError(failure)); setLoading(false); setLoaded(false); } });
    return () => controller.abort();
  }, [open, revision]);
  async function run(action: "register" | "remove") {
    if (request.current || disabled || !currentPassword || !loaded || (action === "remove" && !remove)) return;
    if (action === "register" && (!window.isSecureContext || !browserSupportsWebAuthn())) { setError("Passkeys require a supported browser on HTTPS or localhost. Your password continues to work."); return; }
    if (action === "register" && (!name.trim() || name.trim().length > 64 || /[\p{Cc}\p{Cf}]/u.test(name))) { setError("Give this passkey a plain-text name of 1 to 64 characters, such as Personal laptop."); return; }
    const controller = new AbortController(); request.current = controller; setBusy(action); onBusyChange(true); setError(""); setNotice("");
    try {
      if (action === "register") {
        const options = registrationOptions(await apiRequest<unknown>("/api/auth/passkeys/register/options", { method: "POST", body: JSON.stringify({ currentPassword }), signal: controller.signal }));
        if (!mounted.current || controller.signal.aborted) return;
        const response = await startRegistration({ optionsJSON: options });
        if (!mounted.current || controller.signal.aborted) return;
        const payload = await apiRequest<{ passkey?: unknown }>("/api/auth/passkeys/register/verify", { method: "POST", body: JSON.stringify({ response, name: name.trim() }), signal: controller.signal });
        if (!mounted.current || controller.signal.aborted) return;
        const saved = passkeySchema.safeParse(payload?.passkey);
        if (!saved.success) throw new Error("Kinlume could not confirm the passkey was saved. Reload your passkeys before retrying.");
        setPasskeys((items) => [saved.data, ...items.filter((item) => item.id !== saved.data.id)]); setName(""); setNotice("Passkey added. You can now choose Sign in with a passkey on the login page.");
      } else {
        const target = remove!;
        const payload = await apiRequest<{ deleted?: unknown; otherSessionsRevoked?: unknown }>(`/api/auth/passkeys/${encodeURIComponent(target.id)}`, { method: "DELETE", body: JSON.stringify({ currentPassword }), signal: controller.signal });
        if (!mounted.current || controller.signal.aborted) return;
        if (payload?.deleted !== true || payload.otherSessionsRevoked !== true) throw new Error("Kinlume could not confirm this passkey was removed. Reload your passkeys before retrying.");
        setPasskeys((items) => items.filter((item) => item.id !== target.id)); setRemove(null); setNotice("Passkey removed from Kinlume. Other sessions were signed out. You can also remove its saved copy from your device or password manager.");
      }
      onPasswordUsed();
    } catch (failure) { if (mounted.current && !controller.signal.aborted) setError(passkeyError(failure)); }
    finally { if (mounted.current && request.current === controller) { request.current = null; setBusy(null); onBusyChange(false); } }
  }
  const locked = disabled || busy !== null;
  return <section className={styles.section} aria-labelledby={`${id}-title`}>
    <header><Fingerprint size={19} aria-hidden="true" /><div><h3 id={`${id}-title`}>Passkeys</h3><p>Sign in with fingerprint, face, a device PIN, or a security key. Your biometric data stays with your authenticator; Kinlume never receives it.</p></div></header>
    <Button type="button" variant="quiet" aria-expanded={open} aria-controls={`${id}-body`} disabled={locked} onClick={() => { setOpen((value) => !value); setError(""); setNotice(""); if (!open) setLoading(true); }}>{open ? "Hide passkeys" : "Manage passkeys"}</Button>
    {open ? <div id={`${id}-body`} className={styles.content}>
      {loading ? <p role="status">Loading your passkeys…</p> : loaded ? passkeys.length ? <ul className={styles.list}>{passkeys.map((passkey) => <li key={passkey.id}><KeyRound size={17} aria-hidden="true" /><div><strong>{passkey.name}</strong><small>Added {new Date(passkey.createdAt).toLocaleDateString()} · {passkey.lastUsedAt ? `Last used ${new Date(passkey.lastUsedAt).toLocaleDateString()}` : "Not used yet"}{passkey.backedUp ? " · Backed up by your passkey provider" : ""}</small></div><Button variant="quiet" size="sm" disabled={locked || !currentPassword} onClick={() => { setRemove(passkey); setError(""); }} aria-label={`Remove passkey ${passkey.name}`}><Trash2 size={15} aria-hidden="true" />Remove</Button></li>)}</ul> : <p>No passkeys yet. Your password still works.</p> : null}
      <div className={styles.enroll}><label htmlFor={`${id}-name`}>Passkey name<input id={`${id}-name`} value={name} maxLength={64} placeholder="Personal laptop" disabled={locked || !loaded} onChange={(event) => setName(event.target.value)} /></label><Button variant="secondary" disabled={locked || !loaded || !currentPassword || !name.trim()} onClick={() => void run("register")}>{busy === "register" ? <LoaderCircle size={15} className={styles.spin} /> : <Fingerprint size={15} />}{busy === "register" ? "Waiting for your device…" : "Add passkey"}</Button></div>
      <p className={styles.hint}>Enter your current password above to add or remove a passkey. HTTPS or localhost is required. Keep your password for account recovery and security actions.</p>
      {error && !remove ? <p role="alert" className={styles.error}>{error}</p> : null}
      {!loading && !locked ? <button className={styles.reload} type="button" onClick={() => { setLoading(true); setError(""); setRevision((value) => value + 1); }}>Reload passkeys</button> : null}
      {notice ? <p role="status" className={styles.notice}>{notice}</p> : null}
    </div> : null}
    {remove ? <ResourceDialog title="Remove this passkey?" description={`${remove.name} will no longer sign in to Kinlume. Your other active sessions will be signed out. Your password and other passkeys will still work.`} busy={busy !== null} onClose={() => { if (!request.current) setRemove(null); }}><div className={styles.dialog}>{error ? <p role="alert" className={styles.error}>{error}</p> : null}<p>This does not delete the saved copy from your device or password manager.</p><footer><Button variant="quiet" disabled={locked} onClick={() => setRemove(null)}>Keep passkey</Button><Button variant="danger" disabled={locked || !currentPassword} onClick={() => void run("remove")}>{busy === "remove" ? "Removing…" : "Remove passkey"}</Button></footer></div></ResourceDialog> : null}
  </section>;
}
