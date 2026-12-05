"use client";

import { type FormEvent, useRef, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { adaptViewerConnectionFeedback } from "./data-adapters";
import type { FeedbackRating, ViewerConnectionFeedback } from "./types";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";

const ratingOptions: ReadonlyArray<{ value: FeedbackRating; label: string }> = [
  { value: "EXTREMELY_USEFUL", label: "Extremely useful" },
  { value: "USEFUL", label: "Useful" },
  { value: "NEUTRAL", label: "Neutral" },
  { value: "NOT_USEFUL", label: "Not useful" },
  { value: "BAD_MATCH", label: "Bad match" },
];

export function ConnectionFeedbackDialog({ connectionId, personName, feedback, onClose, onSaved }: {
  connectionId: string;
  personName: string;
  feedback: ViewerConnectionFeedback | null;
  onClose: () => void;
  onSaved: (feedback: ViewerConnectionFeedback) => void;
}) {
  const [rating, setRating] = useState<FeedbackRating | null>(feedback?.rating ?? null);
  const [reason, setReason] = useState(feedback?.reason ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const submitLock = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current || !rating) return;
    if (reason.length > 1_000) {
      setError("Keep the optional reason to 1,000 characters or fewer.");
      return;
    }
    submitLock.current = true;
    setSubmitting(true);
    setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/connections/${encodeURIComponent(connectionId)}/feedback`, {
        method: "POST",
        body: JSON.stringify({ rating, reason }),
      });
      const saved = adaptViewerConnectionFeedback(payload);
      if (!saved) {
        setError("The server returned an unexpected feedback response. Your draft is still here.");
        return;
      }
      onSaved(saved);
      onClose();
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Your private feedback could not be saved. Please try again.");
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  return <ResourceDialog
    title={`Private feedback for ${personName}`}
    description="This private input improves your matching. It is not a public endorsement or reputation label."
    onClose={onClose}
    busy={submitting}
  >
    <form className="resource-form connection-feedback-form" onSubmit={submit}>
      <fieldset className="feedback-rating-group">
        <legend>How useful was this connection?</legend>
        <div>
          {ratingOptions.map((option) => <label key={option.value}>
            <input
              type="radio"
              name="connection-feedback-rating"
              value={option.value}
              checked={rating === option.value}
              onChange={() => { setRating(option.value); setError(""); }}
            />
            <span>{option.label}</span>
          </label>)}
        </div>
      </fieldset>
      <label>
        <span>Reason (optional)</span>
        <textarea
          aria-label="Reason (optional)"
          value={reason}
          onChange={(event) => { setReason(event.target.value); setError(""); }}
          maxLength={1_000}
          rows={4}
          placeholder="What made this connection useful, neutral, or a poor fit?"
        />
        <small>{reason.length}/1,000 · Visible only to you and Kinlume&apos;s matching system.</small>
      </label>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer>
        <Button type="button" variant="quiet" onClick={onClose} disabled={submitting}>Cancel</Button>
        <Button type="submit" disabled={submitting || !rating}>
          {submitting ? <><LoaderCircle className="spin" size={15} /> Saving…</> : <><Check size={15} /> Save private feedback</>}
        </Button>
      </footer>
    </form>
  </ResourceDialog>;
}
