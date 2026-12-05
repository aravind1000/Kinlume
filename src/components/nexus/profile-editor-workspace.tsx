"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, Plus, Save, ShieldCheck, Trash2, Upload } from "lucide-react";
import { z } from "zod";
import { identityGraphPatchSchema, profilePatchSchema, visibilitySchema } from "@/lib/validation/profile";
import { apiRequest, NexusApiError } from "./api-client";
import { NEXION_PROFILE_CHANGED_EVENT } from "./profile-events";
import { ResourceDialog } from "./resource-dialog";
import { Avatar, Button, LoadingState } from "./ui";
import styles from "./profile-editor.module.css";

type Graph = Required<z.infer<typeof identityGraphPatchSchema>>;
type Item = Graph["goals"][number];
type Visibility = Item["visibility"];
type Row = Item & { clientKey: string };
const graphKeys = ["goals", "skills", "interests", "needs", "offers"] as const;
type GraphKey = typeof graphKeys[number];
type GraphState = Record<GraphKey, Row[]>;
const fieldLabels = {
  firstName: "First name", lastName: "Last name", headline: "Headline", bio: "Bio",
  city: "City", region: "Region or state", country: "Country", countryCode: "Country code", timezone: "Timezone", ageRange: "Age range", languages: "Languages (comma separated)",
  currentFocus: "Current focus", currentBuilding: "Currently building", currentLearning: "Currently learning", currentExploring: "Currently exploring", availability: "Availability",
} as const;
type Field = keyof typeof fieldLabels;
type Fields = Record<Field, string>;
const sections = [{ id: "basics", label: "Basics" }, { id: "about", label: "About" }, { id: "focus", label: "Focus" }, { id: "skills", label: "Skills & interests" }, { id: "goals", label: "Goals" }, { id: "exchange", label: "Needs & offers" }, { id: "privacy", label: "Privacy" }] as const;
type Section = typeof sections[number]["id"];
const hashSections: Record<string, Section> = { details: "basics", basics: "basics", about: "about", focus: "focus", goals: "goals", skills: "skills", interests: "skills", needs: "exchange", offers: "exchange", privacy: "privacy" };
const visibilityLabels = { PRIVATE: "Private", MATCHING_ONLY: "Matching only", CONNECTIONS_ONLY: "Connections only", PUBLIC: "Public" } as const;
const privacyLabels = { name: "Name", headline: "Headline", bio: "Bio", avatarUrl: "Profile photo", ageRange: "Age range", location: "Location", languages: "Languages", currentFocus: "Current focus", currentBuilding: "Currently building", currentLearning: "Currently learning", currentExploring: "Currently exploring" } as const;
const graphLabels = { goals: "Goals", skills: "Skills", interests: "Interests", needs: "Looking for", offers: "Can help with" } as const;
const graphLimits = { goals: 20, skills: 30, interests: 30, needs: 20, offers: 20 } as const;
const textAreas = new Set<Field>(["bio", "currentFocus", "currentBuilding", "currentLearning", "currentExploring"]);
const maxLengths: Record<Field, number> = { firstName: 60, lastName: 60, headline: 160, bio: 2000, city: 100, region: 100, country: 100, countryCode: 2, timezone: 80, ageRange: 20, languages: 1039, currentFocus: 500, currentBuilding: 500, currentLearning: 500, currentExploring: 500, availability: 200 };
const graphRowSchema = z.object({ id: z.string().optional(), description: z.string().nullable().optional(), visibility: visibilitySchema, status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"]).optional(), proficiency: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"]).optional() });
const namedItem = z.object({ name: z.string() });
const editorUserSchema = z.object({
  id: z.string().min(1),
  profile: z.object({
    firstName: z.string(), lastName: z.string(), headline: z.string().nullable().optional(), bio: z.string().nullable().optional(),
    city: z.string().nullable().optional(), region: z.string().nullable().optional(), country: z.string().nullable().optional(), countryCode: z.string().nullable().optional(),
    timezone: z.string().nullable().optional(), ageRange: profilePatchSchema.shape.ageRange, languages: z.array(z.string()).optional(), avatarUrl: z.string().nullable().optional(),
    currentFocus: z.string().nullable().optional(), currentBuilding: z.string().nullable().optional(), currentLearning: z.string().nullable().optional(), currentExploring: z.string().nullable().optional(), availability: z.string().nullable().optional(),
  }),
  preference: z.object({ defaultProfileVisibility: visibilitySchema.optional(), defaultGoalVisibility: visibilitySchema.optional(), defaultNeedVisibility: visibilitySchema.optional(), defaultOfferVisibility: visibilitySchema.optional(), locationVisibility: visibilitySchema.optional() }).nullable().optional(),
  profilePrivacy: z.array(z.object({ field: z.string(), visibility: visibilitySchema })),
  goals: z.array(graphRowSchema.extend({ goal: namedItem })), skills: z.array(graphRowSchema.extend({ skill: namedItem })), interests: z.array(graphRowSchema.extend({ interest: namedItem })), needs: z.array(graphRowSchema.extend({ need: namedItem })), offers: z.array(graphRowSchema.extend({ offer: namedItem })),
});
type Defaults = { profile: Visibility; goals: Visibility; needs: Visibility; offers: Visibility; location: Visibility };
const initialDefaults: Defaults = { profile: "MATCHING_ONLY", goals: "MATCHING_ONLY", needs: "MATCHING_ONLY", offers: "MATCHING_ONLY", location: "MATCHING_ONLY" };
function graphPayload(graph: GraphState): Graph { return Object.fromEntries(graphKeys.map((key) => [key, graph[key].map(({ clientKey: _key, ...item }) => { void _key; return item; })])) as Graph; }
function sectionFor(field: string): Section {
  if (field === "bio") return "about";
  if (["currentFocus", "currentBuilding", "currentLearning", "currentExploring", "availability"].includes(field)) return "focus";
  if (["skills", "interests"].includes(field)) return "skills";
  if (field === "goals") return "goals";
  if (["needs", "offers"].includes(field)) return "exchange";
  return "basics";
}
function VisibilitySelect({ value, onChange, label }: { value: Visibility; onChange: (value: Visibility) => void; label: string }) {
  return <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as Visibility)}>{Object.entries(visibilityLabels).map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select>;
}

export function ProfileEditor() {
  const router = useRouter(); const id = useId();
  const [fields, setFields] = useState<Fields | null>(null);
  const [graph, setGraph] = useState<GraphState>({ goals: [], skills: [], interests: [], needs: [], offers: [] });
  const [privacy, setPrivacy] = useState<Record<string, Visibility>>({}); const [defaults, setDefaults] = useState<Defaults>(initialDefaults);
  const [locationEdit, setLocationEdit] = useState<Visibility | null>(null); const [avatar, setAvatar] = useState<string | undefined>();
  const [busy, setBusy] = useState<"save" | "photo" | null>(null); const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [refresh, setRefresh] = useState(0); const [accessLost, setAccessLost] = useState<number | null>(null);
  const [section, setSection] = useState<Section>("basics"); const [discardOpen, setDiscardOpen] = useState(false); const [baseline, setBaseline] = useState("");
  const baselineFields = useRef<Fields | null>(null); const baselinePrivacy = useRef<Record<string, Visibility>>({}); const ownerId = useRef<string | undefined>(undefined);
  const mounted = useRef(false); const pending = useRef<"save" | "photo" | null>(null); const mutation = useRef<AbortController | null>(null); const rowCounter = useRef(0);
  const form = useRef<HTMLFormElement>(null); const focusTarget = useRef<string | null>(null); const [focusTick, setFocusTick] = useState(0);
  const snapshot = fields ? JSON.stringify({ fields, graph: graphPayload(graph), privacy, locationEdit }) : "";
  const dirty = Boolean(fields && baseline && snapshot !== baseline);

  useEffect(() => {
    mounted.current = true;
    const readHash = () => { const next = hashSections[window.location.hash.slice(1)]; if (next) setSection(next); };
    readHash(); window.addEventListener("hashchange", readHash);
    return () => { mounted.current = false; mutation.current?.abort(); window.removeEventListener("hashchange", readHash); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ user: unknown }>("/api/me", { signal: controller.signal }).then(({ user }) => {
      if (controller.signal.aborted) return;
      const parsed = editorUserSchema.safeParse(user);
      if (!parsed.success) throw new Error("Your complete profile could not be loaded safely. Retry before editing.");
      const data = parsed.data; const profile = data.profile;
      const nextFields = Object.fromEntries((Object.keys(fieldLabels) as Field[]).map((key) => [key, key === "languages" && Array.isArray(profile.languages) ? profile.languages.join(", ") : typeof profile[key] === "string" ? profile[key] : ""])) as Fields;
      const preference = data.preference;
      const nextPrivacy = Object.fromEntries(data.profilePrivacy.map(({ field, visibility }) => [field, visibility]));
      const nextGraph = Object.fromEntries(graphKeys.map((key) => [key, data[key].map((row, index) => {
        const relation = key === "interests" ? "interest" : key.slice(0, -1);
        const entity = (row as unknown as Record<string, unknown>)[relation] as { name: string };
        return { clientKey: row.id ?? `${key}-${index}`, name: entity.name, visibility: row.visibility,
          ...(typeof row.description === "string" ? { description: row.description } : {}),
          ...(["goals", "needs", "offers"].includes(key) && row.status ? { status: row.status } : {}),
          ...(key === "skills" ? { proficiency: row.proficiency ?? "INTERMEDIATE" } : {}),
        };
      })])) as GraphState;
      setDefaults({ profile: preference?.defaultProfileVisibility ?? "MATCHING_ONLY", goals: preference?.defaultGoalVisibility ?? "MATCHING_ONLY", needs: preference?.defaultNeedVisibility ?? "MATCHING_ONLY", offers: preference?.defaultOfferVisibility ?? "MATCHING_ONLY", location: preference?.locationVisibility ?? "MATCHING_ONLY" });
      baselineFields.current = nextFields; baselinePrivacy.current = nextPrivacy; ownerId.current = data.id;
      setFields(nextFields); setGraph(nextGraph); setPrivacy(nextPrivacy); setLocationEdit(null); setAvatar(typeof profile.avatarUrl === "string" ? profile.avatarUrl : undefined);
      setBaseline(JSON.stringify({ fields: nextFields, graph: graphPayload(nextGraph), privacy: nextPrivacy, locationEdit: null })); setError("");
    }).catch((failure: unknown) => { if (!controller.signal.aborted) showFailure(failure, "Your profile could not be loaded."); });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);
  useEffect(() => {
    const target = focusTarget.current; if (!target) return;
    form.current?.querySelector<HTMLElement>(`[data-focus="${target}"]`)?.focus(); focusTarget.current = null;
  }, [section, focusTick]);
  function focus(field: string, nextSection: Section) { focusTarget.current = field; setSection(nextSection); setFocusTick((value) => value + 1); }
  function begin(kind: "save" | "photo") { if (pending.current) return null; pending.current = kind; const controller = new AbortController(); mutation.current = controller; setBusy(kind); setError(""); setNotice(""); return controller; }
  function finish(controller: AbortController) { if (mutation.current !== controller) return; mutation.current = null; pending.current = null; if (mounted.current && !controller.signal.aborted) setBusy(null); }
  function cancel() { if (pending.current) return; if (dirty) setDiscardOpen(true); else router.push("/profile"); }
  function showFailure(failure: unknown, fallback: string) {
    if (failure instanceof NexusApiError && [401, 403, 404].includes(failure.status)) {
      baselineFields.current = null; baselinePrivacy.current = {}; ownerId.current = undefined;
      setFields(null); setGraph({ goals: [], skills: [], interests: [], needs: [], offers: [] }); setPrivacy({}); setAvatar(undefined); setBaseline(""); setLocationEdit(null); setDiscardOpen(false); setNotice(""); setAccessLost(failure.status);
    }
    setError(failure instanceof Error ? failure.message : fallback);
  }

  async function save(event: FormEvent) {
    event.preventDefault(); if (!fields || pending.current || !dirty) return;
    const changedFields = Object.fromEntries((Object.keys(fieldLabels) as Field[]).filter((key) => fields[key] !== baselineFields.current?.[key]).map((key) => [key, key === "languages" ? fields.languages.split(",").map((value) => value.trim()).filter(Boolean) : key === "countryCode" || key === "ageRange" ? fields[key].trim() || null : fields[key]]));
    const changedPrivacy = Object.fromEntries(Object.entries(privacy).filter(([key, value]) => key in privacyLabels && value !== baselinePrivacy.current[key]));
    const input = profilePatchSchema.safeParse({ ...changedFields, identityGraph: graphPayload(graph), ...(Object.keys(changedPrivacy).length ? { fieldPrivacy: changedPrivacy } : {}), ...(locationEdit ? { preferences: { locationVisibility: locationEdit } } : {}) });
    if (!input.success) {
      const issue = input.error.issues[0]!; const graphKey = issue.path[0] === "identityGraph" ? String(issue.path[1]) as GraphKey : null;
      const field = graphKey ?? String(issue.path[0]);
      setError(`${graphKey ? graphLabels[graphKey] : fieldLabels[field as Field] ?? "Profile"}: ${issue.message}`);
      focus(graphKey ? `${graphKey}-${typeof issue.path[2] === "number" ? issue.path[2] : 0}` : field, sectionFor(field)); return;
    }
    const controller = begin("save"); if (!controller) return;
    try {
      const saved = await apiRequest<{ user: unknown }>("/api/me", { method: "PATCH", body: JSON.stringify(input.data), signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      const confirmed = editorUserSchema.safeParse(saved.user);
      if (!confirmed.success || (ownerId.current && confirmed.data.id !== ownerId.current)) throw new Error("The save response was incomplete. Refresh to check your profile before trying again.");
      setBaseline(snapshot); window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); router.push("/profile"); router.refresh();
    } catch (failure) { if (mounted.current && !controller.signal.aborted) showFailure(failure, "Profile could not be saved."); }
    finally { finish(controller); }
  }
  async function upload(file?: File) {
    if (!file || pending.current) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setError("Choose a JPEG, PNG, or WebP image."); return; }
    if (file.size === 0 || file.size > 8 * 1024 * 1024) { setError("Choose a non-empty image no larger than 8 MiB."); return; }
    const controller = begin("photo"); if (!controller) return;
    try {
      const data = new FormData(); data.append("file", file);
      const result = await apiRequest<{ object: { url: string } }>("/api/uploads", { method: "POST", body: data, signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (typeof result.object?.url !== "string" || !result.object.url) throw new Error("The photo response was incomplete. Refresh to check before uploading again.");
      setAvatar(result.object.url); setNotice("Profile photo updated. Photo changes are saved immediately."); window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); router.refresh();
    } catch (failure) { if (mounted.current && !controller.signal.aborted) showFailure(failure, "Photo could not be uploaded."); }
    finally { finish(controller); }
  }
  async function removePhoto() {
    if (!avatar) return; const controller = begin("photo"); if (!controller) return;
    try {
      const result = await apiRequest<{ removed: boolean }>("/api/uploads", { method: "DELETE", signal: controller.signal });
      if (!mounted.current || controller.signal.aborted) return;
      if (result.removed !== true) throw new Error("The photo removal response was incomplete. Refresh to check before trying again.");
      setAvatar(undefined); setNotice("Profile photo removed. Photo changes are saved immediately."); window.dispatchEvent(new Event(NEXION_PROFILE_CHANGED_EVENT)); router.refresh();
    } catch (failure) { if (mounted.current && !controller.signal.aborted) showFailure(failure, "Photo could not be removed."); }
    finally { finish(controller); }
  }
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? sections.length - 1 : event.key === "ArrowRight" ? (index + 1) % sections.length : event.key === "ArrowLeft" ? (index + sections.length - 1) % sections.length : null;
    if (next === null) return; event.preventDefault(); const selected = sections[next]!; setSection(selected.id); document.getElementById(`${id}-tab-${selected.id}`)?.focus();
  }
  function renderField(key: Field) {
    if (!fields) return null;
    return <label className={key === "headline" || textAreas.has(key) ? styles.wide : undefined} key={key}><span>{fieldLabels[key]}</span>{key === "ageRange" ? <select data-focus={key} aria-label={fieldLabels[key]} value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })}><option value="">Prefer not to say</option>{["18–24", "25–34", "35–44", "45–54", "55–64", "65+"].map((label, index) => <option key={label} value={["AGE_18_24", "AGE_25_34", "AGE_35_44", "AGE_45_54", "AGE_55_64", "AGE_65_PLUS"][index]}>{label}</option>)}</select> : textAreas.has(key) ? <textarea data-focus={key} aria-label={fieldLabels[key]} value={fields[key]} rows={key === "bio" ? 5 : 3} maxLength={maxLengths[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} /> : <input data-focus={key} aria-label={fieldLabels[key]} value={fields[key]} aria-required={key === "firstName" || key === "lastName"} maxLength={maxLengths[key]} autoComplete={key === "firstName" ? "given-name" : key === "lastName" ? "family-name" : "off"} placeholder={key === "countryCode" ? "IN" : key === "timezone" ? "Asia/Kolkata" : undefined} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} />}{key === "languages" ? <small>Up to 20 languages, separated by commas.</small> : key === "city" ? <small>Use a city or broad area, never an exact address.</small> : textAreas.has(key) ? <small>{fields[key].length}/{maxLengths[key]}</small> : null}</label>;
  }
  function graphSection(key: GraphKey) {
    const singular = key === "interests" ? "interest" : key.slice(0, -1);
    return <section className={styles.graphSection} key={key} aria-labelledby={`${id}-${key}-heading`}><header><div><h2 id={`${id}-${key}-heading`}>{graphLabels[key]}</h2><p>{graph[key].length} of {graphLimits[key]} entries · each has its own visibility</p></div><Button data-focus={`add-${key}`} type="button" variant="secondary" disabled={Boolean(busy) || graph[key].length >= graphLimits[key]} onClick={() => {
      const visibility = key === "goals" || key === "needs" || key === "offers" ? defaults[key] : defaults.profile;
      const clientKey = `new-${++rowCounter.current}`;
      setGraph((current) => ({ ...current, [key]: [...current[key], { clientKey, name: "", visibility, ...(key === "skills" ? { proficiency: "INTERMEDIATE" as const } : key !== "interests" ? { status: "ACTIVE" as const } : {}) }] })); focus(`${key}-${graph[key].length}`, sectionFor(key));
    }}><Plus size={14} aria-hidden="true" /> Add {singular}</Button></header>
      <div className={styles.rows}>{graph[key].map((item, index) => {
        const update = (patch: Partial<Item>) => setGraph((current) => ({ ...current, [key]: current[key].map((row) => row.clientKey === item.clientKey ? { ...row, ...patch } : row) }));
        return <div className={styles.graphRow} key={item.clientKey}>
          <label className={styles.entryName}><span>{key} entry {index + 1}</span><input data-focus={`${key}-${index}`} aria-required="true" value={item.name} maxLength={120} onChange={(event) => update({ name: event.target.value })} /></label>
          <label><span>Visibility</span><VisibilitySelect value={item.visibility} onChange={(visibility) => update({ visibility })} label={`${key} ${index + 1} visibility`} /></label>
          {key === "skills" ? <label><span>Proficiency</span><select aria-label={`Skill ${index + 1} proficiency`} value={item.proficiency ?? "INTERMEDIATE"} onChange={(event) => update({ proficiency: event.target.value as Item["proficiency"] })}>{["BEGINNER", "INTERMEDIATE", "ADVANCED", "EXPERT"].map((level) => <option key={level} value={level}>{level[0]}{level.slice(1).toLowerCase()}</option>)}</select></label> : key !== "interests" ? <label><span>Status</span><select aria-label={`${key} ${index + 1} status`} value={item.status ?? "ACTIVE"} onChange={(event) => update({ status: event.target.value as Item["status"] })}>{["ACTIVE", "PAUSED", "COMPLETED", "ARCHIVED"].map((status) => <option key={status} value={status}>{status[0]}{status.slice(1).toLowerCase()}</option>)}</select></label> : null}
          <Button type="button" variant="quiet" className={styles.remove} aria-label={`Remove ${key} ${index + 1}`} onClick={() => { setGraph((current) => ({ ...current, [key]: current[key].filter((row) => row.clientKey !== item.clientKey) })); focus(`add-${key}`, sectionFor(key)); }}><Trash2 size={15} aria-hidden="true" /></Button>
          {key !== "skills" && key !== "interests" ? <label className={styles.description}><span>Description <small>(optional)</small></span><input value={item.description ?? ""} maxLength={500} onChange={(event) => update({ description: event.target.value })} /></label> : null}
        </div>;
      })}</div>{!graph[key].length ? <p className={styles.empty}>Add a {singular} when you have something specific to share.</p> : null}
    </section>;
  }

  if (!fields) return <section className={styles.loading}>{error ? <><p role="alert">{error}</p>{accessLost ? <Button onClick={() => router.push(accessLost === 401 ? "/login" : "/profile")}>{accessLost === 401 ? "Sign in" : "Return to profile"}</Button> : <Button onClick={() => { setError(""); setRefresh((value) => value + 1); }}>Retry profile</Button>}</> : <LoadingState label="Loading your profile…" />}</section>;
  const visibilityOrder: Visibility[] = ["PRIVATE", "MATCHING_ONLY", "CONNECTIONS_ONLY", "PUBLIC"];
  const effectiveLocation = locationEdit ?? visibilityOrder[Math.min(visibilityOrder.indexOf(privacy.location ?? defaults.profile), visibilityOrder.indexOf(defaults.location))]!;
  return <form ref={form} onSubmit={save} noValidate className={`profile-editor ${styles.editor}`} aria-label="Edit profile" aria-busy={Boolean(busy)}>
    <header className={styles.header}><div><button type="button" className={styles.back} onClick={cancel} disabled={Boolean(busy)}><ArrowLeft size={15} aria-hidden="true" /> Profile</button><h1>Edit your profile.</h1><p>A little context helps the right people find you.</p></div><div className={styles.headerActions}><Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={cancel}>Cancel</Button><Button type="submit" disabled={Boolean(busy) || !dirty}><Save size={15} aria-hidden="true" />{busy === "save" ? "Saving…" : "Save profile"}</Button></div></header>
    <div className={styles.workspace}>
      <div className={styles.tabs} role="tablist" aria-label="Profile sections" data-horizontal-scroll>{sections.map((item, index) => <button key={item.id} type="button" role="tab" id={`${id}-tab-${item.id}`} aria-controls={`${id}-panel-${item.id}`} aria-selected={section === item.id} tabIndex={section === item.id ? 0 : -1} onKeyDown={(event) => tabKey(event, index)} onClick={() => setSection(item.id)}>{item.label}</button>)}</div>
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      {notice ? <p role="status" className={styles.notice}><Check size={15} aria-hidden="true" />{notice}</p> : null}
      <fieldset disabled={Boolean(busy)} className={styles.controls}>
        {sections.map((item) => <div key={item.id} role="tabpanel" id={`${id}-panel-${item.id}`} aria-labelledby={`${id}-tab-${item.id}`} hidden={section !== item.id} className={styles.panel}>
          {item.id === "basics" ? <><div className={`profile-photo-editor ${styles.photo}`}><Avatar initials={`${fields.firstName[0] ?? ""}${fields.lastName[0] ?? ""}`} name={`${fields.firstName} ${fields.lastName}`} src={avatar} size="lg" /><div><label className={styles.photoLabel}><span><Upload size={14} aria-hidden="true" /> Profile photo</span><input aria-label="Profile photo" aria-describedby={`${id}-photo-help`} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file); }} /></label><small id={`${id}-photo-help`}>JPEG, PNG or WebP · up to 8 MiB. Photo changes save immediately, even if you cancel other edits.</small>{busy === "photo" ? <p role="status">Updating photo…</p> : null}</div>{avatar ? <Button type="button" variant="quiet" onClick={() => void removePhoto()}><Trash2 size={14} aria-hidden="true" />Remove photo</Button> : null}</div><div className={styles.fields}>{(["firstName", "lastName", "headline", "city", "region", "country", "countryCode", "timezone", "languages", "ageRange"] as Field[]).map(renderField)}</div></> : null}
          {item.id === "about" ? <><h2>Tell your story</h2><p className={styles.help}>Share the experience, perspective, or curiosity you bring to a conversation.</p><div className={styles.fields}>{renderField("bio")}</div></> : null}
          {item.id === "focus" ? <><h2>What matters right now?</h2><p className={styles.help}>Keep this current so introductions have a useful starting point.</p><div className={styles.fields}>{(["currentFocus", "currentBuilding", "currentLearning", "currentExploring", "availability"] as Field[]).map(renderField)}</div></> : null}
          {item.id === "skills" ? <>{graphSection("skills")}{graphSection("interests")}</> : null}
          {item.id === "goals" ? graphSection("goals") : null}
          {item.id === "exchange" ? <>{graphSection("needs")}{graphSection("offers")}</> : null}
          {item.id === "privacy" ? <><div className={styles.privacyIntro}><ShieldCheck size={19} aria-hidden="true" /><div><h2>You choose what is shared</h2><p>Private stays with you. Matching only can inform recommendations without appearing on your public profile. Connections only is limited to accepted connections.</p></div></div><p className={styles.help}>Fields without a custom rule use {visibilityLabels[defaults.profile].toLowerCase()}. Location also respects your location preference; changing it here updates both controls.</p><div className={styles.privacyFields}>{Object.entries(privacyLabels).map(([field, label]) => <label key={field}><span>{label} visibility</span><VisibilitySelect label={`${field} visibility`} value={field === "location" ? effectiveLocation : privacy[field] ?? defaults.profile} onChange={(visibility) => { setPrivacy((current) => ({ ...current, [field]: visibility })); if (field === "location") setLocationEdit(visibility); }} /></label>)}</div></> : null}
        </div>)}
      </fieldset>
      <footer className={styles.footer}><span role="status">{busy === "save" ? "Saving your changes…" : busy === "photo" ? "Updating your photo…" : dirty ? "You have unsaved changes" : "No unsaved changes"}</span><small>Photo changes save separately.</small></footer>
    </div>
    {discardOpen ? <ResourceDialog title="Discard profile changes?" description="Your unsaved profile edits will be lost. Any photo changes are already saved." onClose={() => setDiscardOpen(false)}><div className={styles.confirmation}><Button type="button" variant="secondary" onClick={() => setDiscardOpen(false)}>Keep editing</Button><Button type="button" variant="danger" onClick={() => { setDiscardOpen(false); router.push("/profile"); }}>Discard changes</Button></div></ResourceDialog> : null}
  </form>;
}
