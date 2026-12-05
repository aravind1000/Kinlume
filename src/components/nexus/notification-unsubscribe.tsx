"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, LoaderCircle, MailX, ShieldCheck } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button } from "./ui";

type ViewState = "READING" | "READY" | "SUBMITTING" | "SUCCESS" | "INVALID";

export function NotificationUnsubscribe() {
  const [state, setState] = useState<ViewState>("READING");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const fragment = window.location.hash;
    // Keep the opaque credential out of referrers, screenshots of the address
    // bar, browser history, and subsequent same-page navigation immediately.
    window.history.replaceState(null, "", window.location.pathname);
    const value = new URLSearchParams(fragment.startsWith("#") ? fragment.slice(1) : fragment).get("token");
    queueMicrotask(() => {
      if (!active) return;
      if (!value || value.length > 2_048 || /[\u0000-\u001F\u007F]/u.test(value)) {
        setState("INVALID");
        return;
      }
      setToken(value);
      setState("READY");
    });
    return () => { active = false; };
  }, []);

  async function confirm() {
    if (!token || state !== "READY") return;
    setState("SUBMITTING");
    setError("");
    try {
      await apiRequest<{ accepted: true }>("/api/notifications/unsubscribe", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
      setToken(null);
      setState("SUCCESS");
    } catch (requestError: unknown) {
      setToken(null);
      setState("INVALID");
      setError(requestError instanceof NexusApiError
        ? requestError.message
        : "This unsubscribe link could not be used.");
    }
  }

  return (
    <main className="standalone-state" id="main-content">
      <section className="state-card unsubscribe-card" aria-live="polite">
        <span className={`state-card-icon${state === "SUCCESS" ? " success" : state === "INVALID" ? " error" : ""}`}>
          {state === "SUCCESS" ? <CheckCircle2 size={25} /> : state === "INVALID" ? <MailX size={25} /> : <ShieldCheck size={25} />}
        </span>
        <p className="eyebrow">Email preferences</p>
        <h1>{state === "SUCCESS" ? "Preference updated." : "Change email delivery?"}</h1>
        {state === "READING" ? <p>Preparing a secure confirmation&hellip;</p> : null}
        {state === "READY" || state === "SUBMITTING" ? (
          <>
            <p>Confirm to stop the optional email described by this link. Security and legal messages remain enabled.</p>
            <Button type="button" onClick={() => void confirm()} disabled={state === "SUBMITTING"}>
              {state === "SUBMITTING" ? <><LoaderCircle className="spin" size={16} /> Updating&hellip;</> : "Confirm unsubscribe"}
            </Button>
            <small>Opening this page alone never changes your preferences.</small>
          </>
        ) : null}
        {state === "SUCCESS" ? (
          <>
            <p>Your email preference has been saved. In-app notifications were not changed.</p>
            <Link className="button button-secondary" href="/settings?tab=notifications#notifications">Review email preferences</Link>
          </>
        ) : null}
        {state === "INVALID" ? (
          <>
            <p role="alert">{error || "This link is invalid, expired, or was already used."}</p>
            <Link className="button button-secondary" href="/settings?tab=notifications#notifications">Open notification settings</Link>
          </>
        ) : null}
      </section>
    </main>
  );
}
