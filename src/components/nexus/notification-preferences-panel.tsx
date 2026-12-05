"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Bell, Check, Clock3, LockKeyhole, RotateCcw, Save } from "lucide-react";
import { z } from "zod";
import { notificationPreferencePatchSchema } from "@/lib/validation/account";
import { apiRequest, NexusApiError } from "./api-client";
import { Button, LoadingState } from "./ui";
import styles from "./notification-preferences-panel.module.css";

const categories = ["CONNECTIONS", "MESSAGES", "OPPORTUNITIES", "CIRCLES", "EVENTS", "CONSTELLATIONS", "RECOMMENDATIONS", "SECURITY", "LEGAL"] as const;
const modes = ["IMMEDIATE", "DAILY", "WEEKLY", "OFF"] as const;
type Category = typeof categories[number];
type Mode = typeof modes[number];

const labels: Record<Category, string> = {
  CONNECTIONS: "Connections", MESSAGES: "Messages", OPPORTUNITIES: "Opportunities",
  CIRCLES: "Circles", EVENTS: "Events", CONSTELLATIONS: "Constellations",
  RECOMMENDATIONS: "Recommendations", SECURITY: "Security", LEGAL: "Legal",
};
const descriptions: Record<Category, string> = {
  CONNECTIONS: "Requests, acceptances, and relationship follow-ups.",
  MESSAGES: "Email preferences for conversation updates. Unread chats appear on Messages, not the notification bell.",
  OPPORTUNITIES: "Work, projects, mentorship, and collaboration matches.",
  CIRCLES: "Activity in communities you joined.",
  EVENTS: "Reminders for events you plan to attend.",
  CONSTELLATIONS: "Invitations and team collaboration updates.",
  RECOMMENDATIONS: "Selected people and discoveries from Kinlume.",
  SECURITY: "Verification, passwords, and account protection.",
  LEGAL: "Required policy, privacy, and account notices.",
};
function essential(category: Category) { return category === "SECURITY" || category === "LEGAL"; }
function validRevision(value: string) { return /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n; }
const minuteSchema = z.number().int().min(0).max(1_439).nullable();
const stateSchema = z.object({
  revision: z.string().refine(validRevision),
  globalEmailUnsubscribed: z.boolean(),
  globalEmailUnsubscribedAt: z.string().datetime().nullable(),
  timezone: z.string().min(1).max(100).refine((timezone) => {
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }); return true; } catch { return false; }
  }),
  timezoneSource: z.enum(["PROFILE", "UTC_FALLBACK"]),
  quietHoursStartMinute: minuteSchema,
  quietHoursEndMinute: minuteSchema,
  categories: z.array(z.object({ category: z.enum(categories), mode: z.enum(modes), locked: z.boolean() }).strict()).length(9),
}).strict().superRefine((value, context) => {
  if (!validRevision(value.revision)) return;
  const input = notificationPreferencePatchSchema.safeParse({
    revision: value.revision,
    globalEmailUnsubscribed: value.globalEmailUnsubscribed,
    quietHoursStartMinute: value.quietHoursStartMinute,
    quietHoursEndMinute: value.quietHoursEndMinute,
    categories: value.categories.map(({ category, mode }) => ({ category, mode })),
  });
  if (!input.success) context.addIssue({ code: "custom", message: "Invalid preference snapshot" });
  if (value.categories.some((row) => row.locked !== essential(row.category))) context.addIssue({ code: "custom", message: "Invalid required-email permissions" });
  if (value.globalEmailUnsubscribed !== (value.globalEmailUnsubscribedAt !== null)) context.addIssue({ code: "custom", message: "Invalid email pause state" });
  if (value.timezoneSource === "UTC_FALLBACK" && value.timezone !== "UTC") context.addIssue({ code: "custom", message: "Invalid fallback timezone" });
});
type PreferenceState = z.infer<typeof stateSchema>;
function parseState(payload: unknown): PreferenceState | null {
  const parsed = z.object({ settings: stateSchema }).safeParse(payload);
  if (!parsed.success) return null;
  return { ...parsed.data.settings, categories: [...parsed.data.settings.categories].sort((a, b) => categories.indexOf(a.category) - categories.indexOf(b.category)) };
}
function timeValue(minutes: number | null): string {
  return minutes === null ? "" : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
function timeMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour! * 60 + minute!;
}
function draftKey(settings: PreferenceState, start: string, end: string) {
  return JSON.stringify({ paused: settings.globalEmailUnsubscribed, start, end, categories: settings.categories.map(({ category, mode }) => ({ category, mode })) });
}
function statusOf(error: unknown) {
  if (error instanceof NexusApiError) return error.status;
  return typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 0;
}

export function NotificationPreferencesPanel({ onBusyChange, onDirtyChange }: { onBusyChange?: (busy: boolean) => void; onDirtyChange?: (dirty: boolean) => void } = {}) {
  const id = useId();
  const [settings, setSettings] = useState<PreferenceState | null>(null);
  const [baseline, setBaseline] = useState<PreferenceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [stale, setStale] = useState(false);
  const [accessLost, setAccessLost] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [quietStart, setQuietStart] = useState("");
  const [quietEnd, setQuietEnd] = useState("");
  const mounted = useRef(false);
  const pending = useRef(false);
  const reading = useRef(true);
  const mutation = useRef<AbortController | null>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const dirty = Boolean(settings && baseline && draftKey(settings, quietStart, quietEnd) !== draftKey(baseline, timeValue(baseline.quietHoursStartMinute), timeValue(baseline.quietHoursEndMinute)));

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; mutation.current?.abort(); };
  }, []);
  useEffect(() => { onBusyChange?.(saving); }, [onBusyChange, saving]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  useEffect(() => { onDirtyChange?.(dirty); }, [onDirtyChange, dirty]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, saving]);
  useEffect(() => {
    const controller = new AbortController();
    reading.current = true;
    apiRequest<unknown>("/api/notification-settings", { signal: controller.signal }).then((payload) => {
      if (controller.signal.aborted || !mounted.current) return;
      const parsed = parseState(payload);
      if (!parsed) throw new Error("Your complete email preferences could not be loaded safely.");
      setSettings(parsed); setBaseline(parsed);
      setQuietStart(timeValue(parsed.quietHoursStartMinute)); setQuietEnd(timeValue(parsed.quietHoursEndMinute));
      setError(""); setAccessLost(null);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted || !mounted.current) return;
      const status = statusOf(failure);
      if ([401, 403, 404].includes(status)) setAccessLost(status);
      setError(failure instanceof NexusApiError ? failure.message : "Email preferences could not be loaded safely. Please retry.");
    }).finally(() => {
      if (controller.signal.aborted || !mounted.current) return;
      reading.current = false; setLoading(false);
    });
    return () => controller.abort();
  }, [refresh]);

  function reload() {
    if (reading.current || pending.current) return;
    reading.current = true;
    setSettings(null); setBaseline(null); setQuietStart(""); setQuietEnd("");
    setLoading(true); setError(""); setStale(false); setSaved(false);
    setRefresh((value) => value + 1);
  }
  function reset() {
    if (!baseline || pending.current || stale) return;
    setSettings(baseline); setQuietStart(timeValue(baseline.quietHoursStartMinute)); setQuietEnd(timeValue(baseline.quietHoursEndMinute));
    setError(""); setSaved(false);
  }
  function updateMode(category: Category, mode: Mode) {
    if (pending.current || stale || essential(category) || !modes.includes(mode)) return;
    setSettings((current) => current ? { ...current, categories: current.categories.map((row) => row.category === category ? { ...row, mode } : row) } : current);
    setSaved(false); setError("");
  }
  function updateQuiet(kind: "start" | "end", value: string) {
    if (pending.current || stale) return;
    if (kind === "start") setQuietStart(value); else setQuietEnd(value);
    setSaved(false); setError("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || pending.current || stale || !dirty) return;
    const start = timeMinutes(quietStart); const end = timeMinutes(quietEnd);
    if ((quietStart === "") !== (quietEnd === "")) {
      setError("Set both quiet-hour times, or leave both blank.");
      (quietStart === "" ? startInput : endInput).current?.focus(); return;
    }
    if (quietStart !== "" && (start === null || end === null || start === end)) {
      setError("Quiet hours need two different valid times."); startInput.current?.focus(); return;
    }
    const input = notificationPreferencePatchSchema.safeParse({
      revision: settings.revision, globalEmailUnsubscribed: settings.globalEmailUnsubscribed,
      quietHoursStartMinute: start, quietHoursEndMinute: end,
      categories: settings.categories.map(({ category, mode }) => ({ category, mode })),
    });
    if (!input.success) { setError("These email preferences are invalid. Reload before trying again."); setStale(true); return; }
    pending.current = true;
    const controller = new AbortController(); mutation.current = controller;
    setSaving(true); setSaved(false); setError("");
    try {
      const payload = await apiRequest<unknown>("/api/notification-settings", { method: "PATCH", body: JSON.stringify(input.data), signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      const parsed = parseState(payload);
      if (!parsed || BigInt(parsed.revision) !== BigInt(settings.revision) + 1n || draftKey(parsed, timeValue(parsed.quietHoursStartMinute), timeValue(parsed.quietHoursEndMinute)) !== draftKey(settings, quietStart, quietEnd)) {
        setStale(true); setError("The server did not confirm these changes. Reload email preferences before trying again."); return;
      }
      setSettings(parsed); setBaseline(parsed);
      setQuietStart(timeValue(parsed.quietHoursStartMinute)); setQuietEnd(timeValue(parsed.quietHoursEndMinute)); setSaved(true);
    } catch (failure: unknown) {
      if (!mounted.current || controller.signal.aborted) return;
      const status = statusOf(failure);
      if ([401, 403, 404].includes(status)) {
        setSettings(null); setBaseline(null); setQuietStart(""); setQuietEnd(""); setAccessLost(status); setStale(false); setSaved(false);
      }
      if (status === 409) { setStale(true); setError("Email preferences changed in another session. Reload before saving again."); }
      else setError(failure instanceof NexusApiError ? failure.message : "Email preferences could not be saved. Your changes are still here.");
    } finally {
      if (mutation.current === controller) { mutation.current = null; pending.current = false; }
      if (mounted.current && !controller.signal.aborted) setSaving(false);
    }
  }

  const heading = <header className={styles.header}><div><h2 id={`${id}-heading`}>Email notifications</h2><p>Choose when email reaches you. In-app notifications are unchanged.</p></div><Bell size={19} aria-hidden="true" /></header>;
  if (loading) return <section className={styles.panel} id="notifications" aria-labelledby={`${id}-heading`}>{heading}<LoadingState label="Loading email preferences…" /></section>;
  if (!settings) return <section className={styles.panel} id="notifications" aria-labelledby={`${id}-heading`}>{heading}<p className={styles.error} role="alert">{error}</p>{accessLost ? <a className="button button-secondary" href={accessLost === 401 ? "/login" : "/settings"}>{accessLost === 401 ? "Sign in" : "Return to settings"}</a> : <Button type="button" variant="secondary" onClick={reload}>Retry loading email preferences</Button>}</section>;

  return <section className={`notification-preferences ${styles.panel}`} id="notifications" aria-labelledby={`${id}-heading`}>
    {heading}
    <form onSubmit={save} aria-label="Email notification preferences" aria-busy={saving} noValidate>
      <fieldset disabled={saving || stale} className={styles.controls}>
        <label className={styles.pauseRow}>
          <span><strong>Pause all optional email</strong><small>Required security and legal email stays on. Your in-app activity is unaffected.</small></span>
          <input type="checkbox" aria-label="Pause all optional email" checked={settings.globalEmailUnsubscribed} disabled={saving || stale} onChange={(event) => {
            if (pending.current || stale) return;
            setSettings({ ...settings, globalEmailUnsubscribed: event.target.checked }); setSaved(false); setError("");
          }} />
        </label>
        {settings.globalEmailUnsubscribed ? <p className={styles.paused}>Optional email is {baseline?.globalEmailUnsubscribed ? "paused" : "set to pause when you save"}. Category choices below are kept for when you resume.</p> : null}
        <fieldset className={styles.categories}>
          <legend>Email frequency by category</legend>
          {settings.categories.map((preference) => <label className={styles.row} key={preference.category}>
            <span><strong>{labels[preference.category]} {preference.locked ? <span className={styles.required}><LockKeyhole size={11} aria-hidden="true" />Required</span> : null}</strong><small id={`${id}-${preference.category}-help`}>{descriptions[preference.category]}</small></span>
            <select aria-label={`${labels[preference.category]} email frequency`} aria-describedby={`${id}-${preference.category}-help`} value={preference.mode} disabled={preference.locked || saving || stale} onChange={(event) => updateMode(preference.category, event.target.value as Mode)}>
              <option value="IMMEDIATE">Immediate</option><option value="DAILY">Daily digest</option><option value="WEEKLY">Weekly digest</option><option value="OFF">Off</option>
            </select>
          </label>)}
        </fieldset>
        <fieldset className={styles.quiet}>
          <legend>Optional email quiet hours</legend>
          <p className={styles.timezone}><Clock3 size={14} aria-hidden="true" /><span>{settings.timezoneSource === "PROFILE" ? `Profile timezone: ${settings.timezone}` : "Timezone: UTC fallback"}</span></p>
          <div className={styles.timeFields}>
            <label><span>Quiet hours start</span><input ref={startInput} aria-label="Quiet hours start" aria-describedby={`${id}-quiet-help`} type="time" value={quietStart} disabled={saving || stale} onChange={(event) => updateQuiet("start", event.target.value)} /></label>
            <label><span>Quiet hours end</span><input ref={endInput} aria-label="Quiet hours end" aria-describedby={`${id}-quiet-help`} type="time" value={quietEnd} disabled={saving || stale} onChange={(event) => updateQuiet("end", event.target.value)} /></label>
            <Button type="button" variant="quiet" disabled={saving || stale || (!quietStart && !quietEnd)} onClick={() => {
              if (pending.current || stale) return;
              setQuietStart(""); setQuietEnd(""); setSaved(false); setError("");
            }}>Clear quiet hours</Button>
          </div>
          <p className={styles.help} id={`${id}-quiet-help`}>Quiet hours and digests use this timezone. Leave both blank for any time of day. Overnight intervals are supported. Security and legal email is never delayed.</p>
        </fieldset>
      </fieldset>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {saved ? <p className={styles.success} role="status"><Check size={15} aria-hidden="true" />Email preferences saved.</p> : null}
      {stale ? <p className={styles.help}>Reloading replaces your unsaved choices with the latest saved preferences.</p> : null}
      <footer className={styles.footer}>
        <span>{saving ? "Saving email preferences…" : dirty ? "Unsaved email changes" : "Up to date"}</span>
        <div>{stale ? <Button type="button" variant="secondary" onClick={reload} disabled={saving}>Reload email preferences</Button> : <Button type="button" variant="secondary" onClick={reset} disabled={saving || !dirty}><RotateCcw size={14} aria-hidden="true" />Reset email changes</Button>}
          <Button type="submit" disabled={saving || stale || !dirty}><Save size={14} aria-hidden="true" />{saving ? "Saving…" : "Save email preferences"}</Button></div>
      </footer>
    </form>
  </section>;
}
