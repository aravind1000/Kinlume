"use client";

import { FormEvent, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";

type AdminScope = "MODERATION_WRITE" | "APPEAL_RESOLVE" | "LAUNCH_ACCESS_WRITE" | "DEAD_LETTER_RETRY" | "ROLE_WRITE";

export function AdminStepUpDialog({ scopes, onElevated, onClose }: {
  scopes: readonly AdminScope[];
  onElevated: () => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      await apiRequest("/api/admin/step-up", { method: "POST", body: JSON.stringify({ password, scopes }) });
      setPassword("");
      onElevated();
    } catch (requestError) {
      setPassword("");
      setError(requestError instanceof NexusApiError ? requestError.message : "Administrator verification failed.");
      setSubmitting(false);
    }
  }

  return <ResourceDialog
    title="Verify this administrator action"
    description="Re-enter your password. This short-lived authorization is bound to this browser session and only the requested operation."
    onClose={onClose}
    busy={submitting}
  >
    <form className="resource-form" onSubmit={submit}>
      <label><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={1_024} required /></label>
      <p className="audit-copy"><ShieldCheck size={15} /> Passwords are verified server-side and are never written to audit logs.</p>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button><Button type="submit" disabled={submitting || !password}>{submitting ? "Verifying..." : "Verify and continue"}</Button></footer>
    </form>
  </ResourceDialog>;
}
