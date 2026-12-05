"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { apiRequest, NexusApiError } from "./api-client";
import { ResourceDialog } from "./resource-dialog";
import { Button } from "./ui";
import eventStyles from "./event-detail.module.css";

export type EditableOpportunity = {
  id: string; type: string; title: string; description: string; location?: string | null; remote: boolean;
  deadline?: string | null; skills: { skill: { name: string } }[]; visibility?: string;
  budgetMin?: string | number | null; budgetMax?: string | number | null; currency?: string | null; applicationLimit?: number | null;
};
export type EditableEvent = {
  id: string; title: string; description: string; startsAt: string; endsAt?: string | null; timezone: string;
  location?: string | null; mode: string; capacity?: number | null; meetingUrl?: string | null; tags?: string[];
};

export function localDateInput(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const part = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}`;
}
const commaList = (value: string) => [...new Set(value.split(",").map((item) => item.trim()).filter(Boolean))];
const nullableNumber = (value: string) => value.trim() ? Number(value) : null;

export function OpportunityEditor({ opportunity, onClose, onSaved }: { opportunity: EditableOpportunity; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ title: opportunity.title, description: opportunity.description, type: opportunity.type, skills: opportunity.skills.map(({ skill }) => skill.name).join(", "), location: opportunity.location ?? "", remote: opportunity.remote, deadline: localDateInput(opportunity.deadline), visibility: opportunity.visibility ?? "PUBLIC", budgetMin: String(opportunity.budgetMin ?? ""), budgetMax: String(opportunity.budgetMax ?? ""), currency: opportunity.currency ?? "", applicationLimit: String(opportunity.applicationLimit ?? "") });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  function update(key: keyof typeof form, value: string | boolean) { setForm((current) => ({ ...current, [key]: value })); }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try {
      const budgetMin = nullableNumber(form.budgetMin); const budgetMax = nullableNumber(form.budgetMax);
      if (budgetMin !== null && budgetMax !== null && budgetMax < budgetMin) throw new Error("Maximum budget must be at least the minimum budget.");
      await apiRequest(`/api/opportunities/${encodeURIComponent(opportunity.id)}`, { method: "PATCH", body: JSON.stringify({ ...form, title: form.title.trim(), description: form.description.trim(), skills: commaList(form.skills), location: form.location.trim() || null, deadline: form.deadline ? new Date(form.deadline).toISOString() : null, budgetMin, budgetMax, currency: form.currency.trim().toUpperCase() || null, applicationLimit: nullableNumber(form.applicationLimit) }) });
      onSaved();
    } catch (requestError) { setError(requestError instanceof NexusApiError || requestError instanceof Error ? requestError.message : "This listing could not be updated."); setBusy(false); }
  }
  return <ResourceDialog title="Edit opportunity" description="Keep your listing accurate. Existing applications stay attached to this opportunity." onClose={onClose} busy={busy}>
    <form className="resource-form" onSubmit={submit}>
      <label><span>Title</span><input value={form.title} onChange={(event) => update("title", event.target.value)} minLength={4} maxLength={140} required /></label>
      <label><span>Description</span><textarea value={form.description} onChange={(event) => update("description", event.target.value)} minLength={20} maxLength={8000} rows={5} required /></label>
      <div className="field-pair"><label><span>Opportunity type</span><select value={form.type} onChange={(event) => update("type", event.target.value)}>{["JOB", "FREELANCE", "MENTORSHIP", "COFOUNDER", "PROJECT", "EVENT", "COMPETITION", "COLLABORATION", "LEARNING"].map((type) => <option key={type}>{type}</option>)}</select></label><label><span>Visibility</span><select value={form.visibility} onChange={(event) => update("visibility", event.target.value)}><option value="PUBLIC">Public</option><option value="CONNECTIONS_ONLY">Connections only</option><option value="MATCHING_ONLY">Matching only</option><option value="PRIVATE">Private</option></select></label></div>
      <label><span>Skills, separated by commas</span><input value={form.skills} onChange={(event) => update("skills", event.target.value)} /><small>Up to 20 skills, with 80 characters per skill.</small></label>
      <div className="field-pair"><label><span>Location</span><input value={form.location} onChange={(event) => update("location", event.target.value)} maxLength={160} /></label><label className="toggle-label"><span>Remote welcome</span><input type="checkbox" checked={form.remote} onChange={(event) => update("remote", event.target.checked)} /><i /></label></div>
      <div className="field-pair"><label><span>Minimum budget</span><input type="number" min="0" max="100000000" step="0.01" value={form.budgetMin} onChange={(event) => update("budgetMin", event.target.value)} /></label><label><span>Maximum budget</span><input type="number" min="0" max="100000000" step="0.01" value={form.budgetMax} onChange={(event) => update("budgetMax", event.target.value)} /></label></div>
      <div className="field-pair"><label><span>Currency code</span><input value={form.currency} onChange={(event) => update("currency", event.target.value.toUpperCase())} minLength={3} maxLength={3} pattern="[A-Za-z]{3}" placeholder="INR" /></label><label><span>Application limit</span><input type="number" min="1" max="100000" value={form.applicationLimit} onChange={(event) => update("applicationLimit", event.target.value)} /><small>Leave blank for no limit.</small></label></div>
      <label><span>Deadline (your local time)</span><input type="datetime-local" value={form.deadline} onChange={(event) => update("deadline", event.target.value)} /><small>Clear this field to remove the deadline.</small></label>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save opportunity"}</Button></footer>
    </form>
  </ResourceDialog>;
}

export function EventEditor({ event, onClose, onSaved }: { event: EditableEvent; onClose: () => void; onSaved: () => void }) {
  return <EventEditorForm key={event.id} event={event} onClose={onClose} onSaved={onSaved} />;
}

function EventEditorForm({ event, onClose, onSaved }: { event: EditableEvent; onClose: () => void; onSaved: () => void }) {
  const helpId = useId();
  const [form, setForm] = useState({ title: event.title, description: event.description, startsAt: localDateInput(event.startsAt), endsAt: localDateInput(event.endsAt), timezone: event.timezone, mode: event.mode, location: event.location ?? "", meetingUrl: event.meetingUrl ?? "", capacity: String(event.capacity ?? ""), tags: (event.tags ?? []).join(", ") });
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function update(key: keyof typeof form, value: string) { setForm((current) => ({ ...current, [key]: value })); }
  async function submit(submitEvent: FormEvent) {
    submitEvent.preventDefault(); if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError("");
    try {
      const start = new Date(form.startsAt);
      if (!Number.isFinite(start.getTime()) || start.getTime() <= Date.now()) throw new Error("Choose a future start time.");
      if (form.endsAt && (!Number.isFinite(new Date(form.endsAt).getTime()) || new Date(form.endsAt).getTime() <= start.getTime())) throw new Error("The end time must be after the start time.");
      if (form.title.trim().length < 4 || form.description.trim().length < 20) throw new Error("Add a title of at least 4 characters and a description of at least 20 characters.");
      try { new Intl.DateTimeFormat("en", { timeZone: form.timezone.trim() }); } catch { throw new Error("Choose a valid organizer timezone, such as Asia/Kolkata."); }
      if (form.mode !== "ONLINE" && !form.location.trim()) throw new Error("Add the location or venue for this event.");
      if (form.mode !== "OFFLINE") { let url: URL; try { url = new URL(form.meetingUrl.trim()); } catch { throw new Error("Add a valid http or https meeting URL."); } if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use an http or https meeting URL without embedded credentials."); }
      const capacity = nullableNumber(form.capacity); const tags = commaList(form.tags);
      if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000)) throw new Error("Capacity must be a whole number between 1 and 100,000.");
      if (tags.length > 15 || tags.some((tag) => tag.length > 40)) throw new Error("Use up to 15 tags, with no more than 40 characters each.");
      const payload = await apiRequest<unknown>(`/api/events/${encodeURIComponent(event.id)}`, { method: "PATCH", body: JSON.stringify({ ...form, title: form.title.trim(), description: form.description.trim(), timezone: form.timezone.trim(), startsAt: start.toISOString(), endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null, location: form.location.trim() || null, meetingUrl: form.mode === "OFFLINE" ? null : form.meetingUrl.trim() || null, capacity, tags }), signal: controller.signal });
      const result = payload !== null && typeof payload === "object" && "event" in payload ? payload.event : null;
      if (!result || typeof result !== "object" || !("id" in result) || result.id !== event.id || !("title" in result) || typeof result.title !== "string" || !("startsAt" in result) || typeof result.startsAt !== "string" || !Number.isFinite(new Date(result.startsAt).getTime())) throw new Error("The event update could not be confirmed. Your draft is still here.");
      if (controller.signal.aborted) return;
      onSaved();
    } catch (requestError) { if (!controller.signal.aborted) setError(requestError instanceof Error ? requestError.message : "This event could not be updated."); }
    finally { if (request.current === controller) { request.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  return <ResourceDialog title="Edit event" description="Registered attendees will be notified of changes. Existing RSVPs are preserved." onClose={onClose} busy={busy}>
    <form className={`resource-form ${eventStyles.editor}`} onSubmit={submit}>
      <fieldset disabled={busy}><legend>Event overview</legend>
      <label><span>Event title</span><input value={form.title} onChange={(event) => update("title", event.target.value)} minLength={4} maxLength={160} required /></label>
      <label><span>Description</span><textarea value={form.description} onChange={(event) => update("description", event.target.value)} minLength={20} maxLength={5000} rows={4} required /></label>
      </fieldset><fieldset disabled={busy}><legend>Date and time</legend>
      <div className="field-pair"><label><span>Starts (your local time)</span><input type="datetime-local" value={form.startsAt} onChange={(event) => update("startsAt", event.target.value)} required /></label><label><span>Ends (your local time, optional)</span><input type="datetime-local" value={form.endsAt} min={form.startsAt} onChange={(event) => update("endsAt", event.target.value)} /></label></div>
      <label><span>Organizer timezone</span><input aria-label="Organizer timezone" aria-describedby={`${helpId}-timezone`} value={form.timezone} onChange={(event) => update("timezone", event.target.value)} maxLength={80} required /><small id={`${helpId}-timezone`}>Dates above use your device timezone; this label identifies the organizer&apos;s timezone.</small></label>
      </fieldset><fieldset disabled={busy}><legend>How people will join</legend>
      <div className="field-pair"><label><span>Mode</span><select value={form.mode} onChange={(event) => update("mode", event.target.value)}><option value="ONLINE">Online</option><option value="OFFLINE">In person</option><option value="HYBRID">Hybrid</option></select></label><label><span>Capacity (blank for unlimited)</span><input type="number" min="1" max="100000" value={form.capacity} onChange={(event) => update("capacity", event.target.value)} /></label></div>
      <label><span>Location or venue</span><input value={form.location} onChange={(event) => update("location", event.target.value)} maxLength={200} required={form.mode !== "ONLINE"} /></label>
      {form.mode !== "OFFLINE" ? <label><span>Meeting URL</span><input aria-label="Meeting URL" aria-describedby={`${helpId}-meeting`} type="url" value={form.meetingUrl} onChange={(event) => update("meetingUrl", event.target.value)} maxLength={2000} required /><small id={`${helpId}-meeting`}>Shared only with confirmed attendees. Calendar downloads and shared event links do not include it.</small></label> : null}
      <label><span>Tags, separated by commas</span><input value={form.tags} onChange={(event) => update("tags", event.target.value)} /></label>
      <small>Up to 15 tags, with 40 characters per tag. Leave capacity blank for unlimited places.</small></fieldset>
      {error ? <div className="form-notice error" role="alert">{error}</div> : null}
      <footer><Button type="button" variant="quiet" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save event"}</Button></footer>
    </form>
  </ResourceDialog>;
}
