"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button } from "./ui";

type AppealReceipt = { receipt: string; status: string };

function appealTokenFromFragment(): string | null {
  if (typeof window === "undefined") return null;
  const fragment = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
  const value = new URLSearchParams(fragment).get("token");
  return value && value.length <= 2_048 ? value : null;
}

export function AppealForm() {
  // Keep the bearer out of rendered state. The initializer cannot change the
  // server/client markup, and the effect below only removes it from the URL.
  const token = useRef<string | null>(appealTokenFromFragment());
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<string | null>(null);

  useEffect(() => {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token.current || reason.trim().length < 10) {
      if (!token.current) setError("This appeal link is missing or invalid. Use the complete link from your moderation notice.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const result = await apiRequest<{ appeal?: AppealReceipt; receipt?: string }>("/api/appeals", {
        method: "POST",
        body: JSON.stringify({ token: token.current, reason: reason.trim() }),
      });
      const safeReceipt = result.appeal?.receipt ?? result.receipt;
      if (!safeReceipt) throw new Error("Missing appeal receipt");
      setReceipt(safeReceipt);
      token.current = null;
    } catch (requestError) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Your appeal could not be submitted. Check the link and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (receipt) {
    return <div className="form-notice success" role="status"><ShieldCheck size={18} /> Appeal received. Your private receipt is <strong>{receipt}</strong>.</div>;
  }

  return <form className="auth-form" onSubmit={submit}>
    <label><span>Why should this action be reviewed?</span><textarea rows={6} minLength={10} maxLength={2_000} value={reason} onChange={(event) => setReason(event.target.value)} required /></label>
    <p className="form-help">An independent reviewer will see your explanation and the action category, not unrelated profile activity.</p>
    {error ? <div className="form-notice error" role="alert">{error}</div> : null}
    <Button type="submit" disabled={submitting || reason.trim().length < 10}>{submitting ? "Submitting..." : "Submit appeal"}</Button>
  </form>;
}
