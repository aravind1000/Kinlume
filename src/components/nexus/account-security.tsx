"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, KeyRound, LoaderCircle, LockKeyhole, ShieldAlert, Trash2 } from "lucide-react";
import { accountPasswordSchema, changePasswordSchema, deleteAccountSchema } from "@/lib/validation/account-security";
import { apiRequest, getApiAccessRecoveryPath, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import { PasskeySettings } from "./passkey-settings";
import styles from "./account-security.module.css";

type SecurityAction = "password" | "export" | "delete";
type SecurityFailure = { action: SecurityAction; message: string };
function ErrorNotice({ action, failure }: { action: SecurityAction; failure: SecurityFailure | null }) {
  return failure?.action === action ? <p className={styles.error} role="alert">{failure.message}</p> : null;
}
const deletionWarning = "This permanently removes your profile, uploads, messages, and content, including Circles, events, opportunities, and Constellations you own and their member contributions. Download your data first.";
const retentionWarning = "An active subscription must end before deletion. Security audit records, content retained by other members, payment-provider records, and backups follow their retention policies.";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function validExport(value: unknown): boolean {
  const payload = record(value); const account = record(payload?.account);
  return payload?.formatVersion === 1 && typeof payload.exportedAt === "string" && Number.isFinite(Date.parse(payload.exportedAt))
    && typeof account?.id === "string" && account.id.trim().length > 0;
}

export function AccountSecurity({ onBusyChange }: { onBusyChange?: (busy: boolean) => void } = {}) {
  const router = useRouter();
  const id = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState<SecurityAction | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [failure, setFailure] = useState<SecurityFailure | null>(null);
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const busyCallback = useRef(onBusyChange);
  const downloads = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => { busyCallback.current = onBusyChange; }, [onBusyChange]);
  useEffect(() => {
    mounted.current = true;
    const activeDownloads = downloads.current;
    return () => {
      mounted.current = false; request.current?.abort(); request.current = null;
      busyCallback.current?.(false);
      for (const [url, timer] of activeDownloads) { clearTimeout(timer); URL.revokeObjectURL(url); }
      activeDownloads.clear();
    };
  }, []);
  const disabled = busy !== null || passkeyBusy || redirecting;
  const passkeyBusyChanged = useCallback((value: boolean) => { setPasskeyBusy(value); busyCallback.current?.(value); }, []);

  function clearSensitive() {
    setCurrentPassword(""); setPassword(""); setPasswordConfirmation(""); setConfirmation(""); setShowPasswords(false);
  }
  function validate(action: SecurityAction): boolean {
    const parsed = action === "password" ? changePasswordSchema.safeParse({ currentPassword, password })
      : action === "delete" ? deleteAccountSchema.safeParse({ currentPassword, confirmation })
        : accountPasswordSchema.safeParse({ currentPassword });
    if (!parsed.success) { setFailure({ action, message: parsed.error.issues[0]?.message ?? "Check the required fields." }); return false; }
    if (action === "password" && password !== passwordConfirmation) { setFailure({ action, message: "The new passwords do not match." }); return false; }
    return true;
  }
  function openDelete() {
    if (request.current || passkeyBusy || redirecting || !validate("delete")) return;
    setFailure(null); setNotice(""); setDeleteOpen(true);
  }

  async function run(action: SecurityAction, event?: FormEvent) {
    event?.preventDefault();
    if (request.current || passkeyBusy || redirecting || !validate(action) || (action === "delete" && !deleteOpen)) return;
    const controller = new AbortController(); request.current = controller;
    let timedOut = false; let navigating = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 30_000);
    const current = () => mounted.current && request.current === controller;
    const assertCurrent = () => {
      if (controller.signal.aborted) throw new NexusApiError("This request took too long. Check its status before trying again.", 504, "REQUEST_TIMEOUT");
    };
    setBusy(action); setFailure(null); setNotice(""); busyCallback.current?.(true);
    try {
      if (action === "export") {
        const response = await fetch("/api/me/export", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword }),
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!current()) return;
        assertCurrent();
        const payload: unknown = await response.json().catch(() => null);
        if (!current()) return;
        assertCurrent();
        if (!response.ok) {
          const detail = record(record(payload)?.error);
          throw new NexusApiError(typeof detail?.message === "string" ? detail.message : "Your export could not be created.", response.status, typeof detail?.code === "string" ? detail.code : "EXPORT_FAILED");
        }
        if (!response.headers.get("Content-Type")?.toLowerCase().includes("application/json") || !validExport(payload)) {
          throw new Error("The server did not return a valid account export. No file was downloaded.");
        }
        const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
        const link = document.createElement("a");
        try {
          link.href = url; link.download = "kinlume-account.json"; document.body.append(link); link.click();
        } catch (error) { URL.revokeObjectURL(url); throw error; }
        finally { link.remove(); }
        const timer = setTimeout(() => { URL.revokeObjectURL(url); downloads.current.delete(url); }, 1_000);
        downloads.current.set(url, timer);
        setNotice("Your account export is ready. The download was started; keep the file somewhere private.");
      } else {
        const payload = await apiRequest<unknown>(`/api/me/${action}`, {
          method: action === "delete" ? "DELETE" : "POST",
          body: JSON.stringify(action === "delete" ? { currentPassword, confirmation } : { currentPassword, password }),
          signal: controller.signal,
        });
        if (!current()) return;
        assertCurrent();
        if (record(payload)?.[action === "delete" ? "deleted" : "changed"] !== true) {
          throw new Error("The server did not confirm this account action. Check your account before trying again.");
        }
        clearSensitive(); setDeleteOpen(false); setRedirecting(true); navigating = true;
        setNotice(action === "delete" ? "Account deleted. Returning to Kinlume…" : "Password changed. Taking you to sign in…");
        router.replace(action === "delete" ? "/" : "/login?passwordChanged=1");
        router.refresh();
      }
    } catch (error: unknown) {
      if (!current()) return;
      const message = timedOut ? "This request took too long. Check its status before trying again."
        : error instanceof Error ? error.message : "The account action could not be completed. Please try again.";
      if (error instanceof NexusApiError && [401, 403, 404].includes(error.status)) {
        clearSensitive(); setDeleteOpen(false);
        const recovery = getApiAccessRecoveryPath(error); if (recovery) router.replace(recovery);
      }
      setFailure({ action, message });
    } finally {
      clearTimeout(timeout);
      if (current()) { request.current = null; if (!navigating) { setBusy(null); busyCallback.current?.(false); } }
    }
  }

  return <div className={`account-security ${styles.panel}`} aria-busy={disabled}>
    <div className={styles.authentication}>
      <div className={styles.heading}><LockKeyhole size={17} aria-hidden="true" /><div><h3>Confirm it’s you</h3><p>Use your current password for the account actions below.</p></div></div>
      <label className={styles.field}><span>Current password</span><input aria-label="Current password" aria-describedby={`${id}-current-help`} type={showPasswords ? "text" : "password"} autoComplete="current-password" value={currentPassword} maxLength={128} disabled={disabled} onChange={(event) => setCurrentPassword(event.target.value)} /><small id={`${id}-current-help`}>Required to manage passkeys, change your password, download your data, or delete your account. It is cleared when you leave this section.</small></label>
      <label className={styles.showPasswords}><input type="checkbox" checked={showPasswords} disabled={disabled} onChange={(event) => setShowPasswords(event.target.checked)} />Show passwords</label>
    </div>
    <PasskeySettings currentPassword={currentPassword} disabled={disabled} onBusyChange={passkeyBusyChanged} onPasswordUsed={() => setCurrentPassword("")} />
    <section className={styles.section} aria-labelledby={`${id}-password-title`}>
      <div className={styles.heading}><KeyRound size={17} aria-hidden="true" /><div><h3 id={`${id}-password-title`}>Change password</h3><p>You will be signed out on all devices after a successful change.</p></div></div>
      <form onSubmit={(event) => void run("password", event)} className={styles.passwordForm}>
        <div className={styles.fields}><label className={styles.field}><span>New password</span><input aria-label="New password" aria-describedby={`${id}-new-help`} type={showPasswords ? "text" : "password"} autoComplete="new-password" required minLength={10} maxLength={128} value={password} disabled={disabled} onChange={(event) => setPassword(event.target.value)} /></label>
          <label className={styles.field}><span>Confirm new password</span><input aria-label="Confirm new password" type={showPasswords ? "text" : "password"} autoComplete="new-password" required minLength={10} maxLength={128} value={passwordConfirmation} disabled={disabled} onChange={(event) => setPasswordConfirmation(event.target.value)} /></label></div>
        <p id={`${id}-new-help`} className={styles.hint}>At least 10 characters with uppercase, lowercase, and a number. Choose a password different from your current one.</p>
        <ErrorNotice failure={failure} action="password" />
        <Button type="submit" variant="secondary" disabled={disabled || !currentPassword || !password || !passwordConfirmation}>{busy === "password" ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : null}{busy === "password" ? "Changing password…" : "Change password"}</Button>
      </form>
    </section>
    <section className={styles.section} aria-labelledby={`${id}-export-title`}>
      <div className={styles.actionRow}><div className={styles.heading}><Download size={17} aria-hidden="true" /><div><h3 id={`${id}-export-title`}>Download your data</h3><p>Export your profile, preferences, contributions, sent messages, and account records as JSON.</p></div></div><Button type="button" variant="secondary" onClick={() => void run("export")} disabled={disabled || !currentPassword}>{busy === "export" ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}{busy === "export" ? "Preparing download…" : "Download account data"}</Button></div>
      <ErrorNotice failure={failure} action="export" />
    </section>
    <section className={`${styles.section} ${styles.danger}`} aria-labelledby={`${id}-delete-title`}>
      <div className={styles.heading}><Trash2 size={17} aria-hidden="true" /><div><h3 id={`${id}-delete-title`}>Delete account</h3><p>This cannot be undone.</p></div></div>
      <p className={styles.warning}>{deletionWarning}</p><p className={styles.hint}>{retentionWarning} <Link href="/settings?tab=plan#plan">Review your plan</Link></p>
      <div className={styles.deleteControls}><label className={styles.field}><span>Type DELETE to confirm</span><input aria-label="Type DELETE to confirm" value={confirmation} disabled={disabled} maxLength={6} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" spellCheck={false} /></label><Button type="button" variant="danger" onClick={openDelete} disabled={disabled || !currentPassword || confirmation !== "DELETE"}>Permanently delete account</Button></div>
      {!deleteOpen ? <ErrorNotice failure={failure} action="delete" /> : null}
    </section>
    <p className={notice ? styles.notice : "sr-only"} role="status">{notice}</p>
    {deleteOpen ? <ResourceDialog title="Delete your account?" description="This is permanent and affects the people contributing to spaces you own. Your account is not deleted until you confirm below." onClose={() => { if (!request.current) setDeleteOpen(false); }} busy={busy === "delete"}>
      <div className={styles.dialogBody}><p className={styles.dialogWarning}><ShieldAlert size={18} aria-hidden="true" />There is no undo after your account is deleted.</p><p className={styles.warning}>{deletionWarning}</p><p className={styles.hint}>{retentionWarning}</p><ErrorNotice failure={failure} action="delete" /><footer><Button variant="secondary" disabled={disabled} onClick={() => setDeleteOpen(false)}>Keep account</Button><Button variant="danger" disabled={disabled} onClick={() => void run("delete")}>{busy === "delete" ? <LoaderCircle size={14} className={styles.spin} aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}{busy === "delete" ? "Deleting account…" : "Delete account permanently"}</Button></footer></div>
    </ResourceDialog> : null}
  </div>;
}
