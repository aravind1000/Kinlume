"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowRight, BookOpen, Check, ChevronDown, Clock3, ExternalLink, LoaderCircle, Network, Search, ShieldCheck, Sparkles, Users } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Avatar, Button } from "./ui";
import { PlanLimitNotice, recoveryFromError, type ErrorRecovery } from "./plan-limit-notice";
import styles from "./human-compiler.module.css";

type CompilerPerson = { id: string; name: string; headline: string | null; skills: string[] };
export type CompilerCandidate = {
  role: string; rationale: string; requiredSkills: string[]; candidate: CompilerPerson | null;
  compatibility: number | null; roleFit: number | null; matchedSkills: string[]; missingSkills: string[]; selectionReason: string;
};
export type CompilerResult = { objective: string; candidates: CompilerCandidate[]; gaps: string[]; proposalId: string; expiresAt: string };

const examples = [
  { label: "AI learning product", objective: "Build an AI learning product for teachers. I have a working prototype and need product design, classroom expertise, and engineering help to test it with five schools." },
  { label: "Founder meetup", objective: "Organize a local meetup for early-stage founders. I need help with community outreach, event planning, and a practical workshop for 30 participants." },
  { label: "Climate research project", objective: "Create a research project on local climate resilience. I need data analysis, environmental expertise, and clear storytelling to turn open data into a useful public resource." },
] as const;
function record(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null; }
function strings(value: unknown, limit = 32, length = 2000): value is string[] { return Array.isArray(value) && value.length <= limit && value.every((item) => typeof item === "string" && item.length <= length); }
function score(value: unknown): value is number | null { return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100); }
function nonempty(value: unknown): value is string { return typeof value === "string" && Boolean(value.trim()); }
function invalidResponse(message: string) { return new NexusApiError(message, 502, "INVALID_RESPONSE"); }

export function parseCompilerProposal(payload: unknown): CompilerResult | null {
  const root = record(payload);
  if (!root || !nonempty(root.objective) || root.objective.length > 2000 || typeof root.proposalId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(root.proposalId)
    || typeof root.expiresAt !== "string" || !Number.isFinite(Date.parse(root.expiresAt))
    || !Array.isArray(root.candidates) || root.candidates.length > 8 || !strings(root.gaps)) return null;
  const candidates: CompilerCandidate[] = []; const people = new Set<string>();
  for (const row of root.candidates) {
    const item = record(row);
    if (!item || !nonempty(item.role) || item.role.length > 100 || typeof item.rationale !== "string" || item.rationale.length > 240
      || !strings(item.requiredSkills, 8, 160) || !strings(item.matchedSkills, 8, 160) || !strings(item.missingSkills, 8, 160)
      || !score(item.compatibility) || !score(item.roleFit) || typeof item.selectionReason !== "string") return null;
    let candidate: CompilerPerson | null = null;
    if (item.candidate !== null) {
      const person = record(item.candidate);
      if (!person || !nonempty(person.id) || !nonempty(person.name) || (person.headline !== undefined && person.headline !== null && typeof person.headline !== "string")
        || !strings(person.skills, 150, 160) || people.has(person.id) || item.roleFit === null || item.compatibility === null) return null;
      candidate = { id: person.id, name: person.name, headline: typeof person.headline === "string" ? person.headline : null, skills: person.skills };
      people.add(person.id);
    } else if (item.roleFit !== null || item.compatibility !== null) return null;
    candidates.push({ role: item.role, rationale: item.rationale, requiredSkills: item.requiredSkills, candidate, compatibility: item.compatibility, roleFit: item.roleFit, matchedSkills: item.matchedSkills, missingSkills: item.missingSkills, selectionReason: item.selectionReason });
  }
  return { objective: root.objective, proposalId: root.proposalId, expiresAt: root.expiresAt, candidates, gaps: root.gaps };
}

function RoleRow({ item }: { item: CompilerCandidate }) {
  const person = item.candidate;
  const searchTerms = item.requiredSkills.map((skill) => skill.trim()).filter((skill) => skill.length >= 2);
  const combinedTerms = searchTerms.join(" ");
  // Preserve whole skill names instead of creating a query that exceeds global search's limit.
  const searchQuery = (combinedTerms.length <= 160 ? combinedTerms : searchTerms[0]) || item.role.trim();
  const searchHref = searchQuery.length >= 2 ? `/search?q=${encodeURIComponent(searchQuery)}` : "/search";
  return <article className={styles.role} data-role={item.role}>
    <div className={styles.roleHeading}><h3>{item.role}</h3><span className={person ? styles.coverage : styles.openRole}>{person && item.roleFit !== null ? `${Math.round(item.roleFit)}% skill coverage` : "Open gap"}</span></div>
    {person ? <>
      <div className={styles.person}><Avatar name={person.name} initials={person.name.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase()} accent="blue" size="sm" /><div><Link href={`/profile/${encodeURIComponent(person.id)}`}>{person.name}</Link><p>{person.headline || "Profile headline not shared"}</p></div><Link className={styles.profileLink} href={`/profile/${encodeURIComponent(person.id)}`} aria-label={`View ${person.name}'s profile`}><ExternalLink size={15} aria-hidden="true" /></Link></div>
      {item.matchedSkills.length ? <div className={styles.skills} aria-label="Matched skills">{item.matchedSkills.map((skill, index) => <span key={`${skill}-${index}`}>{skill}</span>)}</div> : null}
      {item.missingSkills.length ? <p className={styles.missing}>Still to confirm: {item.missingSkills.join(", ")}</p> : null}
      <p className={styles.disclaimer}>Connection compatibility: {Math.round(item.compatibility ?? 0)}/100. Skills are self-declared, not verified qualifications.</p>
    </> : <div className={styles.gapBody}><Search size={19} aria-hidden="true" /><div><strong>No strong grounded candidate</strong><p>{item.selectionReason || "No eligible profile has enough public skill evidence for this role."}</p><Link href={searchHref}>Search this role <ArrowRight size={12} aria-hidden="true" /></Link></div></div>}
    <details className={styles.reason}><summary>Role details <ChevronDown size={13} aria-hidden="true" /></summary><div>{item.rationale ? <p>{item.rationale}</p> : null}{person && item.selectionReason ? <p>{item.selectionReason}</p> : null}<p><strong>Required skills: </strong>{item.requiredSkills.length ? item.requiredSkills.join(", ") : "Clarify this role before selecting someone."}</p></div></details>
  </article>;
}

export function HumanCompiler({ initialObjective = "" }: { initialObjective?: string }) { return <CompilerContent key={initialObjective} initialObjective={initialObjective} />; }
function CompilerContent({ initialObjective }: { initialObjective: string }) {
  const inputId = useId(); const resultId = useId(); const input = useRef<HTMLTextAreaElement>(null);
  const [objective, setObjective] = useState(initialObjective); const [result, setResult] = useState<CompilerResult | null>(null);
  const [submitting, setSubmitting] = useState(false); const [saving, setSaving] = useState(false); const [savedId, setSavedId] = useState("");
  const [error, setError] = useState<ErrorRecovery | null>(null); const [saveError, setSaveError] = useState<ErrorRecovery | null>(null);
  const [expired, setExpired] = useState(false); const [expanded, setExpanded] = useState(false); const [savedGaps, setSavedGaps] = useState<string[]>([]);
  const [compiledBrief, setCompiledBrief] = useState("");
  const compileRequest = useRef<AbortController | null>(null); const saveRequest = useRef<AbortController | null>(null); const currentProposal = useRef<string | null>(null);
  useEffect(() => () => { compileRequest.current?.abort(); saveRequest.current?.abort(); currentProposal.current = null; }, []);
  useEffect(() => {
    if (!result || savedId) return;
    const remaining = Date.parse(result.expiresAt) - Date.now();
    const check = () => { if (Date.parse(result.expiresAt) <= Date.now()) setExpired(true); };
    const timer = window.setTimeout(check, Math.max(0, Math.min(remaining, 2_147_483_647)));
    window.addEventListener("focus", check); document.addEventListener("visibilitychange", check);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", check); document.removeEventListener("visibilitychange", check); };
  }, [result, savedId]);

  function changeObjective(value: string) {
    if (saveRequest.current || compileRequest.current) return;
    setObjective(value); setError(null);
  }
  function prefillExample(value: string) { changeObjective(value); input.current?.focus(); }
  async function compile(event: FormEvent) {
    event.preventDefault(); if (compileRequest.current || saveRequest.current) return;
    const brief = objective.trim();
    if (brief.length < 10 || brief.length > 2000) { setError({ message: "Describe your objective in 10 to 2,000 characters.", planLimit: false }); return; }
    const controller = new AbortController(); compileRequest.current = controller; currentProposal.current = null;
    setSubmitting(true); setError(null); setSaveError(null); setResult(null); setSavedId(""); setSavedGaps([]); setExpired(false); setExpanded(false);
    try {
      const parsed = parseCompilerProposal(await apiRequest<unknown>("/api/human-compiler", { method: "POST", body: JSON.stringify({ objective: brief }), signal: controller.signal }));
      if (!parsed) throw invalidResponse("The proposal could not be confirmed. Your objective is still here; please try again.");
      if (controller.signal.aborted || compileRequest.current !== controller) return;
      currentProposal.current = parsed.proposalId; setResult(parsed); setCompiledBrief(brief); setExpired(Date.parse(parsed.expiresAt) <= Date.now());
    } catch (value: unknown) { if (!controller.signal.aborted) setError(recoveryFromError(value, "The Human Compiler could not build a grounded team.", true)); }
    finally { if (compileRequest.current === controller) { compileRequest.current = null; if (!controller.signal.aborted) setSubmitting(false); } }
  }
  async function save() {
    if (!result || savedId || compileRequest.current || saveRequest.current || currentProposal.current !== result.proposalId || objective.trim() !== compiledBrief) return;
    if (Date.parse(result.expiresAt) <= Date.now()) { setExpired(true); return; }
    const controller = new AbortController(); saveRequest.current = controller; const proposalId = result.proposalId; setSaving(true); setSaveError(null);
    try {
      const candidateIds = result.candidates.flatMap((item) => item.candidate ? [item.candidate.id] : []);
      const payload = record(await apiRequest<unknown>("/api/constellations", { method: "POST", body: JSON.stringify({ objective: result.objective, candidateIds, proposalId, visibility: "CONNECTIONS_ONLY", save: true }), signal: controller.signal }));
      const constellation = record(payload?.constellation);
      if (!nonempty(constellation?.id) || (payload?.gaps !== undefined && !strings(payload.gaps, 40))) throw invalidResponse("The save could not be confirmed. Retry to check this same proposal without creating another team.");
      if (controller.signal.aborted || currentProposal.current !== proposalId) return;
      setSavedId(constellation.id); setSavedGaps(strings(payload?.gaps, 40) ? payload.gaps : []);
    } catch (value: unknown) {
      if (controller.signal.aborted || currentProposal.current !== proposalId) return;
      if (value instanceof NexusApiError && [401, 403, 404].includes(value.status)) { currentProposal.current = null; setResult(null); setSavedId(""); setSavedGaps([]); setError(recoveryFromError(value, "This proposal is no longer available. Compile a fresh team.", true)); }
      else { if (value instanceof NexusApiError && value.status === 409 && /expired/i.test(value.message)) setExpired(true); setSaveError(recoveryFromError(value, "Could not save this constellation. You can retry the same proposal.", true)); }
    } finally { if (saveRequest.current === controller) { saveRequest.current = null; if (!controller.signal.aborted) setSaving(false); } }
  }
  const candidates = result?.candidates.filter((item) => item.candidate).length ?? 0;
  const busy = submitting || saving; const validObjective = objective.trim().length >= 10 && objective.trim().length <= 2000;
  const briefChanged = Boolean(result) && objective.trim() !== compiledBrief;
  return <div className={`compiler-page ${styles.page}`}>
    <header className={styles.header}><div><span className={styles.eyebrow}><Network size={15} aria-hidden="true" />Human Compiler</span><h1>Build the right team.</h1><p>Start with a clear objective. Find people with relevant skills and see what is still missing.</p></div><Link className="button button-secondary" href="/constellations">Saved constellations</Link></header>
    <nav className={styles.navigation} aria-label="AI tools"><Link href="/agent"><Sparkles size={16} aria-hidden="true" />Ask Kinlume</Link><Link href="/compiler" aria-current="page"><Network size={16} aria-hidden="true" />Human Compiler</Link><Link href="/constellations">Saved teams</Link></nav>
    <div className={styles.layout}><div className={styles.main}>
      <section className={`compiler-input ${styles.input}`} aria-labelledby={`${inputId}-heading`}>
        <h2 id={`${inputId}-heading`}>What are you working toward?</h2><p>Include the problem, audience, stage, and the help you need.</p>
        <form onSubmit={compile} aria-busy={submitting}>
          <label htmlFor={inputId}>Team objective</label><textarea id={inputId} ref={input} value={objective} onChange={(event) => changeObjective(event.target.value)} placeholder="I have a prototype for a learning app. I need design and classroom expertise to test it with teachers…" rows={4} minLength={10} maxLength={2000} required disabled={busy} aria-describedby={`${inputId}-hint ${inputId}-count`} />
          <div className={styles.inputMeta}><span id={`${inputId}-hint`}>Specific context helps identify useful roles.</span><span id={`${inputId}-count`}>{objective.length}/2000</span></div>
          <div className={styles.examples}><span>Try a brief:</span>{examples.map((example) => <button key={example.label} type="button" disabled={busy} onClick={() => prefillExample(example.objective)}>{example.label}</button>)}</div>
          {error ? <PlanLimitNotice recovery={error} /> : null}
          <footer><span><ShieldCheck size={14} aria-hidden="true" />Authorized, discovery-eligible profiles</span><Button type="submit" disabled={busy || !validObjective}>{submitting ? <><LoaderCircle size={14} className={styles.spin} aria-hidden="true" />Compiling roles and people…</> : <><Sparkles size={14} aria-hidden="true" />Compile the team</>}</Button></footer>
        </form>
      </section>
      {submitting ? <section className={styles.state} role="status"><Network size={22} aria-hidden="true" /><div><h2>Finding the shape of this team…</h2><p>Checking relevant public skill evidence and leaving unfilled roles visible.</p></div></section> : null}
      {result ? <section className={`compiler-result ${styles.result}`} aria-labelledby={resultId}>
        <header><div><span className={styles.eyebrow}><Users size={14} aria-hidden="true" />Grounded proposal</span><h2 id={resultId} className={result.objective.length > 160 && !expanded ? styles.clamp : undefined}>{result.objective}</h2>{result.objective.length > 160 ? <button className={styles.textButton} type="button" aria-expanded={expanded} aria-controls={resultId} onClick={() => setExpanded((value) => !value)}>{expanded ? "Show less" : "Show more"}</button> : null}<p>{candidates} live candidate{candidates === 1 ? "" : "s"} across {result.candidates.length} required roles.</p></div></header>
        <div className={styles.saveBar}>{savedId ? <><div role="status"><Check size={15} aria-hidden="true" /><span>Constellation saved. No invitations have been sent.</span></div><Link href={`/constellations/${encodeURIComponent(savedId)}`} className="button button-secondary"><Check size={14} aria-hidden="true" />View constellation</Link></> : <><p>{briefChanged ? "Your brief has changed. Compile the team again to update this proposal before saving." : "Save this proposal, then review candidates and invite people when you are ready."}</p><Button onClick={() => void save()} disabled={saving || expired || briefChanged}>{saving ? <><LoaderCircle size={14} className={styles.spin} aria-hidden="true" />Saving…</> : <>Create Constellation<ArrowRight size={14} aria-hidden="true" /></>}</Button></>}</div>
        {saveError ? <PlanLimitNotice recovery={saveError} /> : null}
        {!savedId ? <p className={expired ? styles.expired : styles.expiry} role={expired ? "status" : undefined}><Clock3 size={13} aria-hidden="true" />{expired ? "This proposal has expired. Compile the team again to refresh the candidates." : <>Valid until <time dateTime={result.expiresAt}>{new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(result.expiresAt))} UTC</time>. Availability is checked again when you save.</>}</p> : <p className={styles.expiry}>This is the compiled snapshot. Open your constellation to review the current saved candidates and gaps.</p>}
        {result.candidates.length ? <div className={`team-role-grid ${styles.roles}`}>{result.candidates.map((item, index) => <RoleRow key={`${item.role}-${index}`} item={item} />)}</div> : <div className={styles.emptyRoles}><Search size={22} aria-hidden="true" /><h3>No roles could be proposed yet</h3><p>Try adding the outcome, skills needed, and your current stage. You can still save this as a starting objective.</p></div>}
        {(savedId ? savedGaps : result.gaps).length ? <section className={styles.gaps} aria-label="Visible gaps"><h3>{savedId ? "Gaps rechecked when saved" : "Visible gaps"}</h3><ul>{(savedId ? savedGaps : result.gaps).map((gap, index) => <li key={`${gap}-${index}`}>{gap}</li>)}</ul></section> : null}
      </section> : !submitting ? <section className={styles.state}><Users size={23} aria-hidden="true" /><div><h2>Your candidate team will appear here</h2><p>Start with a brief. Kinlume shows real profiles and honest gaps, not a fictional perfect team.</p></div></section> : null}
    </div><aside className={styles.side} aria-label="Human Compiler guidance"><section><BookOpen size={19} aria-hidden="true" /><h2>A useful brief includes</h2><ol><li><strong>The outcome</strong><span>What should this team make happen?</span></li><li><strong>Your starting point</strong><span>What exists already, and what do you bring?</span></li><li><strong>The missing pieces</strong><span>Which skills, perspectives, or experience would help?</span></li></ol></section><section className={styles.boundary}><ShieldCheck size={18} aria-hidden="true" /><h2>A proposal, not a promise</h2><p>Skills are self-declared. Confirm availability, interest, and experience together before committing.</p><p>Creating a constellation saves the proposal. It does not contact anyone automatically.</p></section><Link href="/agent" className={styles.agentLink}><Sparkles size={18} aria-hidden="true" /><span><strong>Need help finding your next step?</strong><small>Ask Kinlume Agent</small></span><ArrowRight size={15} aria-hidden="true" /></Link></aside></div>
  </div>;
}
