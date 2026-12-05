"use client";

import { useEffect, useRef, useState } from "react";
import { Check, LockKeyhole, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { z } from "zod";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import settings from "./settings-experience.module.css";
import styles from "./blocked-accounts.module.css";

const blockSchema = z.object({
  id: z.string().min(1).max(191),
  displayName: z.string().trim().min(1).max(200),
  createdAt: z.string().datetime({ offset: true }),
});
const pageSchema = z.object({
  blocks: z.array(blockSchema).max(50),
  nextCursor: z.string().min(1).max(2048).nullable(),
}).refine(({ blocks }) => new Set(blocks.map(({ id }) => id)).size === blocks.length);
const receiptSchema = z.object({ unblocked: z.literal(true), blockId: z.string().min(1) });
type BlockedAccount = z.infer<typeof blockSchema>;
type BlockPage = z.infer<typeof pageSchema>;

export function BlockedAccounts({ disabled = false, onBusyChange }: {
  disabled?: boolean; onBusyChange?: (busy: boolean) => void;
}) {
  const [page, setPage] = useState<BlockPage | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<string | null>>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<BlockedAccount | null>(null);
  const [actionError, setActionError] = useState("");
  const [verificationNeeded, setVerificationNeeded] = useState(false);
  const [unblocking, setUnblocking] = useState(false);
  const section = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const mutation = useRef<AbortController | null>(null);
  const focusFrame = useRef<number | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      mutation.current?.abort();
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  useEffect(() => {
    const controller = new AbortController();
    const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    apiRequest<unknown>(`/api/blocks?limit=20${query}`, { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted) return;
      const parsed = pageSchema.safeParse(payload);
      if (!parsed.success || (cursor !== null && parsed.data.nextCursor === cursor)) throw new Error("Unexpected block list response");
      setPage(parsed.data); setError(""); setVerificationNeeded(false);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setPage(null);
      setError(cause instanceof NexusApiError ? cause.message : "Your blocked accounts could not be verified. Refresh the list to try again.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [cursor, refresh]);

  useEffect(() => {
    if (!unblocking) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unblocking]);

  function reload() {
    if (disabled || mutation.current) return;
    setSelected(null); setActionError(""); setError(""); setNotice(""); setLoading(true); setPage(null);
    setCursor(null); setHistory([]); setRefresh((value) => value + 1);
  }

  function changePage(next: boolean) {
    if (!page || loading || disabled || mutation.current) return;
    if (next && page.nextCursor) {
      setHistory((previous) => [...previous, cursor]); setCursor(page.nextCursor);
    } else if (!next && history.length) {
      setCursor(history.at(-1) ?? null); setHistory((previous) => previous.slice(0, -1));
    } else return;
    setPage(null); setLoading(true); setError(""); setNotice("");
  }

  function focusSection() {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => section.current?.focus());
  }

  function closeDialog() {
    if (mutation.current) return;
    setSelected(null);
    // An uncertain write disables its old trigger until the list is reloaded.
    if (verificationNeeded) focusSection();
  }

  async function unblock() {
    if (!selected || disabled || mutation.current || verificationNeeded) return;
    const account = selected;
    const controller = new AbortController();
    mutation.current = controller; setUnblocking(true); onBusyChange?.(true); setActionError(""); setNotice("");
    try {
      const payload = await apiRequest<unknown>("/api/blocks", { method: "DELETE", signal: controller.signal, body: JSON.stringify({ blockId: account.id }) });
      if (!mounted.current || controller.signal.aborted) return;
      const receipt = receiptSchema.safeParse(payload);
      if (!receipt.success || receipt.data.blockId !== account.id) throw new Error("Unverified unblock response");
      setPage((current) => current ? { ...current, blocks: current.blocks.filter(({ id }) => id !== account.id) } : null);
      setSelected(null); setNotice(`${account.displayName} has been unblocked.`);
      // The triggering row disappears after success; give keyboard users a stable destination.
      focusSection();
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted) return;
      const definitiveFailure = cause instanceof NexusApiError && [400, 403, 422, 429].includes(cause.status);
      if (cause instanceof NexusApiError && cause.status === 401) {
        setPage(null); setSelected(null); setError("Please sign in again to manage your blocked accounts.");
        focusSection();
      } else {
        if (!definitiveFailure) setVerificationNeeded(true);
        setActionError(definitiveFailure ? cause.message : "The result could not be verified. Close this dialog and refresh the list before trying again.");
      }
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (mounted.current) { setUnblocking(false); onBusyChange?.(false); }
    }
  }

  const locked = disabled || unblocking;
  return <section id="blocked-accounts" ref={section} tabIndex={-1} className={`${settings.section} ${styles.section}`} aria-labelledby="blocked-accounts-heading" aria-busy={loading || unblocking}>
    <header className={styles.header}><div><h2 id="blocked-accounts-heading">Blocked accounts</h2><p>Manage the accounts you have blocked. Only you can see this list.</p></div>
      <button type="button" className={styles.refresh} aria-label="Refresh blocked accounts" disabled={locked || loading} onClick={reload}><RefreshCw size={16} aria-hidden="true" /></button>
    </header>
    <div className={styles.note}><LockKeyhole size={15} aria-hidden="true" /><p>Unblocking does not restore previous connections or ended chats. A block placed by the other person stays in place.</p></div>
    {notice ? <p className={styles.success} role="status"><Check size={16} aria-hidden="true" />{notice}</p> : null}
    {loading ? <p className={styles.state} role="status">Loading blocked accounts…</p> : error ? <div className={styles.state}><p role="alert">{error}</p><button type="button" className={settings.secondary} disabled={locked} onClick={reload}>Retry loading blocked accounts</button></div> : page ? <>
      {page.blocks.length ? <ul className={styles.list}>{page.blocks.map((account) => <li key={account.id}>
        <span className={styles.avatar} aria-hidden="true"><UserRound size={19} /></span>
        <div className={styles.identity}><strong>{account.displayName}</strong><span>Blocked <time dateTime={account.createdAt}>{new Date(account.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</time></span></div>
        <button type="button" className={settings.secondary} aria-label={`Unblock ${account.displayName}`} disabled={locked || verificationNeeded} onClick={() => { setSelected(account); setActionError(""); }}>Unblock</button>
      </li>)}</ul> : <div className={styles.state}><ShieldCheck size={23} aria-hidden="true" /><h3>{cursor || page.nextCursor ? "No blocked accounts on this page" : "No blocked accounts"}</h3><p>Accounts you block from a profile or conversation will appear here.</p></div>}
      {verificationNeeded && !selected ? <p className={styles.state} role="alert">Refresh the list to verify the last action before making more changes.</p> : null}
      {(history.length > 0 || page.nextCursor) ? <nav className={styles.pagination} aria-label="Blocked accounts pages"><button type="button" className={settings.secondary} disabled={locked || !history.length} onClick={() => changePage(false)}>Previous</button><span>Page {history.length + 1}</span><button type="button" className={settings.secondary} disabled={locked || !page.nextCursor} onClick={() => changePage(true)}>Next</button></nav> : null}
      <p className={styles.privacy}>Private and anonymous identities remain hidden. Restricted accounts may appear without a name.</p>
    </> : null}
    {selected ? <ResourceDialog title={`Unblock ${selected.displayName}?`} description="They may be able to find you or send a new connection request, depending on your privacy settings. Previous connections and ended chats will not be restored." busy={unblocking} onClose={closeDialog}>
      {actionError ? <p className={styles.dialogError} role="alert">{actionError}</p> : null}
      <div className={`${settings.leaveActions} ${styles.actions}`}><button type="button" className={settings.secondary} disabled={unblocking} onClick={closeDialog}>{verificationNeeded ? "Close and verify" : "Keep blocked"}</button><button type="button" className={settings.primary} disabled={locked || verificationNeeded} onClick={() => void unblock()}>{unblocking ? "Unblocking…" : "Unblock"}</button></div>
    </ResourceDialog> : null}
  </section>;
}
