"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, Check, LoaderCircle, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { reportSchema } from "@/lib/validation/moderation";
import { apiRequest, NexusApiError } from "./api-client";
import styles from "./safety-report.module.css";

type ReportTarget = { type: z.infer<typeof reportSchema>["targetType"]; id: string; label: string };
const receiptSchema = z.object({ report: z.object({ id: z.string().min(1).max(191), status: z.enum(["OPEN", "REVIEWING", "RESOLVED", "DISMISSED", "APPEALED"]), createdAt: z.string().datetime({ offset: true }) }) });
const blockReceiptSchema = z.object({ block: z.object({ id: z.string().min(1).max(191), blockerId: z.string().min(1), blockedId: z.string().min(1), createdAt: z.string().datetime({ offset: true }) }) });
const reasonOptions = [
  ["UNSAFE_BEHAVIOR", "Unsafe behavior"], ["HARASSMENT", "Harassment"], ["HATEFUL_CONTENT", "Hateful content"],
  ["IMPERSONATION", "Impersonation"], ["SCAM", "Scam or fraud"], ["SPAM", "Spam"], ["PRIVACY_VIOLATION", "Privacy violation"], ["OTHER", "Other"],
] as const;

function ReportForm({ target }: { target: ReportTarget }) {
  const [reason, setReason] = useState<z.infer<typeof reportSchema>["reason"]>("UNSAFE_BEHAVIOR");
  const [details, setDetails] = useState("");
  const [block, setBlock] = useState(target.type === "USER");
  const [busy, setBusy] = useState<"report" | "block" | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const received = useRef(false);
  const indeterminate = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); };
  }, []);

  async function sendBlock(controller: AbortController) {
    if (target.type !== "USER" || !mounted.current || controller.signal.aborted) return;
    setBusy("block");
    const payload = await apiRequest<unknown>("/api/blocks", { method: "POST", signal: controller.signal, body: JSON.stringify({ userId: target.id, reason: "Blocked while reporting: " + reason }) });
    if (!mounted.current || controller.signal.aborted) return;
    const result = blockReceiptSchema.safeParse(payload);
    if (!result.success || result.data.block.blockedId !== target.id || result.data.block.blockerId === target.id) throw new Error("Unverified block receipt");
    setBlocked(true);
  }

  async function retryBlock() {
    if (request.current || blocked || target.type !== "USER" || !mounted.current) return;
    const controller = new AbortController(); request.current = controller; setError(""); setBusy("block");
    try { await sendBlock(controller); }
    catch { if (mounted.current && !controller.signal.aborted) setError("Blocking could not be confirmed. Retry blocking without sending another report."); }
    finally { if (request.current === controller) request.current = null; if (mounted.current) setBusy(null); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current || received.current || indeterminate.current || !mounted.current) return;
    const input = reportSchema.safeParse({ targetType: target.type, targetId: target.id, reason, details: details.trim() || undefined });
    if (!input.success) { setError("Check the report reason and keep details under 2,000 characters."); return; }
    const controller = new AbortController(); request.current = controller; setBusy("report"); setError("");
    try {
      const payload = await apiRequest<unknown>("/api/reports", { method: "POST", signal: controller.signal, body: JSON.stringify(input.data) });
      if (!mounted.current || controller.signal.aborted) return;
      const result = receiptSchema.safeParse(payload);
      if (!result.success) { indeterminate.current = true; setUncertain(true); throw new Error("Unverified report receipt"); }
      received.current = true; setReceipt(result.data.report.id);
      if (block && target.type === "USER") await sendBlock(controller);
    } catch (cause: unknown) {
      if (!mounted.current || controller.signal.aborted) return;
      if (received.current) setError("Your report was received, but blocking could not be confirmed. Retry blocking without sending another report.");
      else if (cause instanceof NexusApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) setError(cause.message);
      else { indeterminate.current = true; setUncertain(true); setError("Your report’s delivery could not be confirmed. It may already have been received. To avoid a duplicate, this page will not send it again."); }
    } finally {
      if (request.current === controller) request.current = null;
      if (mounted.current) setBusy(null);
    }
  }

  const backLink = <Link className={styles.back} href="/help#report-and-block"><ArrowLeft size={14} aria-hidden="true" />Help &amp; safety</Link>;
  const danger = <div className={styles.warning}><ShieldCheck size={18} aria-hidden="true" /><p><strong>Is anyone in immediate danger?</strong>Contact local emergency services. Kinlume reporting is not an emergency response channel.</p></div>;
  if (receipt || uncertain) return <div className={styles.page}>{backLink}<section className={styles.receipt} aria-labelledby="report-result-heading"><span className={styles.resultIcon}>{receipt ? <Check size={22} aria-hidden="true" /> : <AlertTriangle size={22} aria-hidden="true" />}</span><h1 id="report-result-heading">{receipt ? "Your report was received." : "Report delivery is unconfirmed."}</h1><p>{receipt ? "The report is recorded for review. You do not need to submit it again." : "The connection ended before a valid receipt was available. This page has stopped further report submissions."}</p>{receipt ? <p className={styles.reference}>Reference <code>{receipt}</code></p> : null}{blocked ? <p className={styles.blocked}><ShieldCheck size={16} aria-hidden="true" />The account is blocked from contacting you.</p> : null}{error ? <p className={styles.error} role="alert">{error}</p> : null}{busy ? <p role="status" className={styles.status}><LoaderCircle size={15} aria-hidden="true" />Blocking person…</p> : null}{target.type === "USER" && !blocked && (block || uncertain) ? <button className={styles.secondary} type="button" disabled={busy !== null} onClick={() => void retryBlock()}>{busy === "block" ? "Blocking…" : "Retry blocking only"}</button> : null}<div className={styles.resultLinks}><Link className={styles.primary} href="/home">Return home</Link><Link className={styles.textLink} href="/help#report-and-block">Safety guidance</Link></div></section></div>;
  return <div className={styles.page}>{backLink}<header className={styles.heading}><h1>Report this {target.label}.</h1><p>Share only the context needed to review this {target.label}.</p></header><form className={styles.form} onSubmit={submit}>
    {danger}
    <label className={styles.field}><span>What best describes the issue?</span><select disabled={busy !== null} value={reason} onChange={(event) => setReason(event.target.value as typeof reason)}>{reasonOptions.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
    <label className={styles.field}><span>What happened? <small>Optional</small></span><textarea aria-label="What happened?" aria-describedby="report-details-hint" disabled={busy !== null} value={details} onChange={(event) => setDetails(event.target.value)} maxLength={2000} rows={4} placeholder="Describe what happened. Avoid sharing unrelated private information." /><span id="report-details-hint" className={styles.fieldHint}>Only include relevant context.<span>{details.length.toLocaleString("en-US")} / 2,000</span></span></label>
    {target.type === "USER" ? <label className={styles.blockChoice}><input type="checkbox" checked={block} disabled={busy !== null} onChange={(event) => setBlock(event.target.checked)} /><span><strong>Block this person after reporting</strong><small>Restricts discovery, new requests, and contact. Blocking is a separate action.</small></span></label> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <footer><Link className={styles.textLink} href="/help#report-and-block">Cancel</Link><button className={styles.primary} type="submit" disabled={busy !== null}>{busy ? <><LoaderCircle className={styles.spin} size={15} aria-hidden="true" />Submitting…</> : "Submit private report"}</button></footer>
  </form></div>;
}

export function SafetyReport() {
  const params = useSearchParams();
  const candidates: readonly [string, ReportTarget["type"], string][] = [
    ["postComment", "POST_COMMENT", "signal comment"], ["post", "POST", "signal"],
    ["circleComment", "CIRCLE_COMMENT", "Circle comment"], ["circlePost", "CIRCLE_POST", "Circle discussion"],
    ["message", "MESSAGE", "message"], ["anonymousIntroduction", "ANONYMOUS_INTRODUCTION", "anonymous request"],
    ["conversation", "CONVERSATION", "anonymous conversation"], ["user", "USER", "person"],
  ];
  const match = candidates.find(([key]) => params.get(key));
  const id = match ? params.get(match[0]) ?? "" : "";
  if (!match || !id.trim() || id.length > 191) return <div className={styles.page}><section className={styles.receipt}><ShieldCheck size={25} aria-hidden="true" /><h1>Choose something to report.</h1><p>Use Report on a person, message, or Circle discussion so the right context is attached. You cannot submit a report without a valid target.</p><Link className={styles.primary} href="/discover">Return to discovery</Link><Link className={styles.textLink} href="/help#report-and-block">Read safety guidance</Link></section></div>;
  const target = { type: match[1], id, label: match[2] };
  return <ReportForm key={target.type + ":" + target.id} target={target} />;
}
