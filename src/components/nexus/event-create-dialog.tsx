"use client";

import { type FormEvent, useId, useRef, useState } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { eventCreateSchema } from "@/lib/validation/community";
import { apiRequest } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import styles from "./event-create-dialog.module.css";

export function CreateEventDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const formId = useId();
  const [form, setForm] = useState({ title: "", description: "", startsAt: "", endsAt: "", mode: "ONLINE", location: "", meetingUrl: "", capacity: "50", tags: "" });
  const [timezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  function field(key: keyof typeof form, value: string) { setForm((current) => ({ ...current, [key]: value })); }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const startsAt = new Date(form.startsAt); const endsAt = form.endsAt ? new Date(form.endsAt) : undefined;
      if (!Number.isFinite(startsAt.getTime()) || (endsAt && !Number.isFinite(endsAt.getTime()))) throw new Error("Choose a valid date and time.");
      const parsed = eventCreateSchema.safeParse({ title: form.title, description: form.description, startsAt: startsAt.toISOString(), endsAt: endsAt?.toISOString(), timezone, mode: form.mode, location: form.location.trim() || undefined, meetingUrl: form.mode === "OFFLINE" ? undefined : form.meetingUrl.trim() || undefined, capacity: form.capacity ? Number(form.capacity) : undefined, tags: [...new Set(form.tags.split(",").map((tag) => tag.trim()).filter(Boolean))] });
      if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(" ")}: ${issue.message}`).join(". "));
      const result = await apiRequest<{ event?: { id?: string } }>("/api/events", { method: "POST", body: JSON.stringify(parsed.data) });
      if (typeof result?.event?.id !== "string" || !result.event.id) throw new Error("We couldn’t confirm creation. Check Hosting before creating the event again.");
      onCreated();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create this event."); }
    finally { submitting.current = false; setBusy(false); }
  }

  return <ResourceDialog title="Create an event" description="Bring people together around something worth sharing." onClose={onClose} busy={busy}>
    <form className={`resource-form ${styles.form}`} onSubmit={submit}>
      <fieldset disabled={busy}>
        <label><span>Event title</span><input value={form.title} onChange={(event) => field("title", event.target.value)} placeholder="A small gathering with a clear purpose" minLength={4} maxLength={160} required /></label>
        <label><span>Description</span><textarea value={form.description} onChange={(event) => field("description", event.target.value)} placeholder="Who should come, what will you discuss, and what will people take away?" minLength={20} maxLength={5000} rows={3} required /></label>
        <div className={styles.pair}><label><span>Starts (your local time)</span><input type="datetime-local" value={form.startsAt} onChange={(event) => field("startsAt", event.target.value)} required /></label><label><span>Ends (optional)</span><input type="datetime-local" min={form.startsAt} value={form.endsAt} onChange={(event) => field("endsAt", event.target.value)} /></label></div>
        <p className={styles.hint}>Times are entered in {timezone}. Guests see the time in their own timezone.</p>
        <div className={styles.pair}><label><span>Mode</span><select value={form.mode} onChange={(event) => field("mode", event.target.value)}><option value="ONLINE">Online</option><option value="OFFLINE">In person</option><option value="HYBRID">Hybrid</option></select></label><label><span>Capacity (blank for unlimited)</span><input type="number" min="1" max="100000" value={form.capacity} onChange={(event) => field("capacity", event.target.value)} /></label></div>
        <label><span>Location or venue</span><input aria-label="Location or venue" aria-describedby={`${formId}-location`} value={form.location} onChange={(event) => field("location", event.target.value)} placeholder={form.mode === "ONLINE" ? "Optional public location" : "City and venue"} maxLength={200} required={form.mode !== "ONLINE"} /><small id={`${formId}-location`}>This field is visible to everyone who can view your event.</small></label>
        {form.mode !== "OFFLINE" ? <label><span>Meeting URL</span><input aria-label="Meeting URL" aria-describedby={`${formId}-meeting`} type="url" value={form.meetingUrl} onChange={(event) => field("meetingUrl", event.target.value)} placeholder="https://meet.example.com/your-room" maxLength={2000} required /><small id={`${formId}-meeting`}>Only you and confirmed attendees can see the meeting link.</small></label> : null}
        <label><span>Tags</span><input aria-label="Tags" aria-describedby={`${formId}-tags`} value={form.tags} onChange={(event) => field("tags", event.target.value)} placeholder="Product, AI, Community" maxLength={614} /><small id={`${formId}-tags`}>Up to 15 topics, separated by commas. Full events use a waiting list automatically.</small></label>
      </fieldset>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? <><LoaderCircle size={15} className="spin" aria-hidden="true" /> Creating…</> : <>Create event <ArrowRight size={15} aria-hidden="true" /></>}</Button></footer>
    </form>
  </ResourceDialog>;
}
