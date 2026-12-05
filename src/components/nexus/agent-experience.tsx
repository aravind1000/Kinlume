"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, BrainCircuit, BriefcaseBusiness, CalendarDays, Check, Copy, CornerDownLeft, ExternalLink, LoaderCircle, Network, Plus, Search, ShieldCheck, Sparkles, Square, Users, RotateCcw } from "lucide-react";
import { apiRequest, isPlanLimitError, NexusApiError } from "./api-client";
import { PlanLimitNotice, recoveryFromError, type ErrorRecovery } from "./plan-limit-notice";
import { ResourceDialog } from "./resource-dialog";
import { agentAnswerBlocks, agentScopes, agentSourceHref, parseAgentAnswer, type AgentAnswer, type AgentProvenance, type AgentScope, type AgentSource, type AgentUsage } from "./agent-data";
import styles from "./agent-experience.module.css";

export { HumanCompiler } from "./human-compiler";

type AgentTurn = { id: string; query: string; scope: AgentScope; response: AgentAnswer; provenance?: AgentProvenance };
type AgentQuestion = { query: string; scope: AgentScope };
const scopeLabels: Record<AgentScope, string> = { all: "All", people: "People", opportunities: "Opportunities", circles: "Circles", events: "Events" };
const sourceLabels: Record<AgentSource["type"], string> = { user: "Person", opportunity: "Opportunity", circle: "Circle", event: "Event" };
const sourceIcons = { user: Users, opportunity: BriefcaseBusiness, circle: Network, event: CalendarDays };
const suggestions: { title: string; description: string; query: string; scope: AgentScope; icon: typeof Users }[] = [
  { title: "Meet someone useful", description: "Discover people beyond your usual network", query: "What people should I meet this week?", scope: "people", icon: Users },
  { title: "Find an opportunity", description: "Explore projects, roles and collaborations", query: "Find opportunities in product design", scope: "opportunities", icon: BriefcaseBusiness },
  { title: "Find your community", description: "Connect around a shared interest", query: "Find AI communities", scope: "circles", icon: Network },
];

function AnswerText({ answer }: { answer: string }) {
  function inline(text: string) {
    return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, index) => part.startsWith("**") && part.endsWith("**")
      ? <strong key={index}>{part.slice(2, -2)}</strong>
      : part.startsWith("`") && part.endsWith("`") ? <code key={index}>{part.slice(1, -1)}</code> : part);
  }
  return <div className={styles.answerText} data-agent-answer>{agentAnswerBlocks(answer).map((block, index) => {
    if (block.type === "heading") return <h3 key={index}>{inline(block.text)}</h3>;
    if (block.type === "paragraph") return <p key={index}>{inline(block.text)}</p>;
    const items = block.items.map((item, itemIndex) => <li key={itemIndex}>{inline(item)}</li>);
    return block.ordered ? <ol key={index} start={block.start}>{items}</ol> : <ul key={index}>{items}</ul>;
  })}</div>;
}

function SourceList({ sources, action }: { sources: AgentSource[]; action: AgentAnswer["action"] }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? sources : sources.slice(0, 4);
  if (!sources.length) return <div className={styles.noSources}><Search size={17} /><span>{["NONE", "BUILD_TEAM", "DRAFT_INTRODUCTION"].includes(action) ? "No linked network records were used. Guidance is not a claim about a specific person or opportunity." : "No matching records to open yet. Try a specific skill, topic or city."}</span></div>;
  return <section className={styles.sources} aria-label="Sources">
    <h3>{sources.length} source{sources.length === 1 ? "" : "s"} from the network</h3>
    <ul>{visible.map((source) => {
      const Icon = sourceIcons[source.type];
      return <li key={source.type + ":" + source.id}><Link href={agentSourceHref(source)} data-agent-source={source.type}>
        <span className={styles.sourceIcon}><Icon size={17} /></span>
        <span className={styles.sourceText}><span>{sourceLabels[source.type]}</span><strong>{source.label}</strong></span>
        <ExternalLink size={14} aria-hidden="true" />
      </Link></li>;
    })}</ul>
    {sources.length > 4 ? <button type="button" className={styles.textButton} onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "Show fewer sources" : `Show all ${sources.length} sources`}</button> : null}
  </section>;
}

export function AgentExperience({ initialPrompt = "" }: { initialPrompt?: string }) {
  const [query, setQuery] = useState(initialPrompt.slice(0, 2000));
  const [scope, setScope] = useState<AgentScope>("all");
  const [turns, setTurns] = useState<AgentTurn[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [pendingQuery, setPendingQuery] = useState("");
  const [slowRequest, setSlowRequest] = useState(false);
  const [failedQuestion, setFailedQuestion] = useState<AgentQuestion | null>(null);
  const [error, setError] = useState<ErrorRecovery | null>(null);
  const [usage, setUsage] = useState<AgentUsage>();
  const [resetOpen, setResetOpen] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const request = useRef<AbortController | null>(null);
  const pendingQuestion = useRef<AgentQuestion | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const latestTurn = useRef<HTMLElement>(null);
  const focusAfterReset = useRef(false);
  const sessionGeneration = useRef(0);
  const copyRequest = useRef(0);

  useEffect(() => () => { request.current?.abort(); request.current = null; sessionGeneration.current += 1; }, []);
  useEffect(() => {
    if (!submitting) return;
    const timer = setTimeout(() => setSlowRequest(true), 8_000);
    return () => clearTimeout(timer);
  }, [submitting]);
  useEffect(() => {
    if (!resetOpen && focusAfterReset.current) {
      focusAfterReset.current = false;
      textarea.current?.focus();
    }
  }, [resetOpen]);
  useEffect(() => {
    const viewport = transcript.current;
    const latest = latestTurn.current;
    if (!turns.length || !viewport || !latest || viewport.scrollHeight <= viewport.clientHeight) return;
    // Only move the result pane. scrollIntoView would also pull the whole page
    // away from the composer, particularly when a result arrives on mobile.
    viewport.scrollTop = Math.max(0, viewport.scrollTop + latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top);
  }, [turns.length]);

  function prepareQuestion(value: string, nextScope = scope) {
    setQuery(value.slice(0, 2000));
    setScope(nextScope);
    setError(null);
    setFailedQuestion(null);
    textarea.current?.focus();
  }

  async function ask(event: FormEvent) {
    event.preventDefault();
    await submitQuestion(query, scope);
  }

  async function submitQuestion(originalDraft: string, requestScope: AgentScope, preserveDraft = false) {
    if (request.current) return;
    const currentQuery = originalDraft.trim();
    if (currentQuery.length < 3 || currentQuery.length > 2000) {
      setError({ message: "Enter a question between 3 and 2,000 characters.", planLimit: false });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    pendingQuestion.current = { query: currentQuery, scope: requestScope };
    setSubmitting(true); setSlowRequest(false); setPendingQuery(currentQuery); setError(null); setFailedQuestion(null); setAnnouncement("");
    try {
      const payload = await apiRequest<unknown>("/api/agent/query", { method: "POST", body: JSON.stringify({ query: currentQuery, scope: requestScope }), signal: controller.signal }, { timeoutMs: 45_000 });
      if (controller.signal.aborted || request.current !== controller) return;
      const result = parseAgentAnswer(payload);
      if (!result) throw new Error("Unexpected Agent response");
      setTurns((current) => [...current, { id: crypto.randomUUID(), query: currentQuery, scope: requestScope, response: result.response, provenance: result.provenance }]);
      setUsage(result.usage);
      setQuery((current) => !preserveDraft && current === originalDraft ? "" : current);
      setAnnouncement(`Search complete. ${result.response.sources.length} source${result.response.sources.length === 1 ? "" : "s"} available.`);
    } catch (requestError: unknown) {
      if (!controller.signal.aborted && request.current === controller) {
        const accessLost = requestError instanceof NexusApiError && [401, 403].includes(requestError.status) && !isPlanLimitError(requestError);
        if (accessLost) {
          sessionGeneration.current += 1;
          setTurns([]); setUsage(undefined); setCopiedId(""); setAnnouncement("");
        }
        if (!accessLost && !isPlanLimitError(requestError)) setFailedQuestion({ query: currentQuery, scope: requestScope });
        setError(requestError instanceof NexusApiError && requestError.code === "REQUEST_TIMEOUT"
          ? { message: "The answer took too long to arrive. Your question and any new draft are still here. You can retry when ready.", planLimit: false }
          : recoveryFromError(requestError, "Kinlume Agent could not complete that grounded search. Your question is still here to retry.", true));
      }
    } finally {
      if (request.current === controller) {
        request.current = null; pendingQuestion.current = null; setSubmitting(false); setPendingQuery("");
      }
    }
  }

  function stopWaiting() {
    if (!request.current) return;
    const question = pendingQuestion.current;
    request.current.abort(); request.current = null; pendingQuestion.current = null;
    setSubmitting(false); setPendingQuery(""); setSlowRequest(false); setFailedQuestion(question);
    setAnnouncement("Stopped waiting for this answer. Your draft is unchanged. The request may still count toward your AI allowance.");
  }

  async function copyAnswer(turn: AgentTurn) {
    const generation = sessionGeneration.current;
    const operation = ++copyRequest.current;
    const current = () => generation === sessionGeneration.current && operation === copyRequest.current;
    const text = [turn.response.answer, ...turn.response.sources.map((source) => `${source.label}: ${new URL(agentSourceHref(source), window.location.origin).href}`)].join("\n\n");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (!current()) return;
      setCopiedId(turn.id); setAnnouncement("Answer and source links copied.");
    } catch {
      if (!current()) return;
      setAnnouncement("Copy is unavailable in this browser. You can select and copy the answer text.");
    }
  }

  function clearSession() {
    if (request.current) return;
    sessionGeneration.current += 1;
    focusAfterReset.current = true;
    setTurns([]); setQuery(""); setError(null); setFailedQuestion(null); setCopiedId(""); setResetOpen(false);
    setAnnouncement("This page's search session was cleared.");
  }

  return <div className={`agent-page ${styles.page}`}>
    <header className={styles.heading}>
      <div><h1>Kinlume Agent</h1><p>A useful person, opportunity or community starts with the right question.</p></div>
      <Link href="/compiler" className={styles.secondaryButton}><Network size={16} /> Build a team <ArrowRight size={14} /></Link>
    </header>
    <nav className={styles.navigation} aria-label="AI tools"><Link href="/agent" aria-current="page"><Sparkles size={16} /> Ask Kinlume</Link><Link href="/compiler"><Network size={16} /> Human Compiler</Link><Link href="/constellations">Saved teams</Link></nav>
    <section className={styles.workspace} aria-label="Agent search workspace">
      <header className={styles.workspaceHeader}>
        <span><ShieldCheck size={15} /> Connected to your network</span>
        <button type="button" className={styles.textButton} disabled={submitting || (!turns.length && !query)} onClick={() => setResetOpen(true)}><Plus size={15} /> New search</button>
      </header>
      <div ref={transcript} className={styles.transcript} role="region" aria-label="Agent search results" tabIndex={0}>
      {!turns.length ? <section className={styles.welcome}>
        <div className={styles.welcomeHeading}><span className={styles.agentMark}><BrainCircuit size={22} /></span><div><h2>What would help you move forward?</h2><p>Search real profiles and resources you have permission to see.</p></div></div>
        <div className={styles.suggestions}>{suggestions.map(({ title, description, query: suggestion, scope: suggestionScope, icon: Icon }) => <button key={title} type="button" onClick={() => prepareQuestion(suggestion, suggestionScope)}><Icon size={19} /><span><strong>{title}</strong><small>{description}</small></span><ArrowRight size={15} /></button>)}</div>
        <p className={styles.tip}>Try a skill, a goal or a topic: “Find someone who knows PostgreSQL.”</p>
      </section> : <div className={`agent-turns ${styles.turns}`}>{turns.map((turn, index) => <article key={turn.id} ref={index === turns.length - 1 ? latestTurn : undefined} className={styles.turn}>
        <div className={styles.question}><div><span>You</span><span>{scopeLabels[turn.scope]}</span></div><h2>{turn.query}</h2></div>
        <div className={styles.answer}>
          <div className={styles.answerHeading}><BrainCircuit size={18} /><strong>Kinlume</strong><span>{turn.provenance?.mode === "AI" ? "AI-assisted" : turn.provenance?.mode === "FALLBACK" ? "Fallback guidance" : turn.provenance?.mode === "LOCAL" ? "Local guidance" : "Network search"}</span></div>
          {turn.provenance?.notice ? <p className={styles.answerNotice}>{turn.provenance.notice}</p> : null}
          <AnswerText answer={turn.response.answer} />
          <SourceList sources={turn.response.sources} action={turn.response.action} />
          {turn.response.action === "BUILD_TEAM" ? <Link className={styles.teamLink} href={`/compiler?objective=${encodeURIComponent(turn.query)}`}><Network size={16} /> Open Human Compiler <ArrowRight size={14} /></Link> : null}
          <div className={styles.answerActions}><button type="button" onClick={() => void copyAnswer(turn)}>{copiedId === turn.id ? <Check size={14} /> : <Copy size={14} />} {copiedId === turn.id ? "Copied" : "Copy answer"}</button><button type="button" onClick={() => prepareQuestion(turn.query, turn.scope)}><RotateCcw size={14} /> Reuse question</button></div>
          {turn.response.followUps.length ? <div className={styles.followUps} aria-label="Suggested questions">{turn.response.followUps.map((followUp) => <button type="button" key={followUp} onClick={() => prepareQuestion(followUp, "all")}>{followUp}<ArrowRight size={13} /></button>)}</div> : null}
        </div>
      </article>)}</div>}
      {submitting ? <div className={styles.pending} role="status"><LoaderCircle size={17} className={styles.spinner} /><span><strong>{slowRequest ? "Still preparing your answer" : "Working on your question"}</strong><small>{pendingQuery}</small>{slowRequest ? <small className={styles.slowNote}>This is taking a little longer. You can keep editing your next question.</small> : null}</span></div> : null}
      </div>
      <form className={`agent-composer ${styles.composer}`} onSubmit={ask} aria-busy={submitting}>
        {error ? <PlanLimitNotice recovery={error} /> : null}
        {failedQuestion && !submitting ? <div className={styles.retry}>
          <details><summary>Question to retry</summary><p>{failedQuestion.query}</p><small>Search in {scopeLabels[failedQuestion.scope]}</small></details>
          <div><button type="button" className={styles.secondaryButton} onClick={() => void submitQuestion(failedQuestion.query, failedQuestion.scope, query.trim() !== failedQuestion.query)}><RotateCcw size={14} /> Retry last question</button><small>A retry may use another AI query. The previous request may already have counted.</small></div>
        </div> : null}
        <fieldset className={styles.scopes} disabled={submitting}><legend>Search in</legend><div>{agentScopes.map((value) => <button key={value} type="button" aria-pressed={scope === value} onClick={() => setScope(value)}>{scopeLabels[value]}</button>)}</div></fieldset>
        <label className={styles.composerLabel} htmlFor="agent-question">Ask Kinlume</label>
        <div className={styles.inputBox}><textarea ref={textarea} id="agent-question" value={query} maxLength={2000} onChange={(event) => setQuery(event.target.value)} placeholder="Find someone who can help with…" rows={2} aria-describedby="agent-input-help" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><div className={styles.inputFooter}><span>{query.length.toLocaleString("en-US")} / 2,000</span><div className={styles.sendActions}>{submitting ? <button type="button" className={styles.secondaryButton} onClick={stopWaiting}><Square size={12} /> Stop waiting</button> : null}<button type="submit" className={styles.sendButton} aria-label="Send" disabled={submitting || query.trim().length < 3}>{submitting ? <LoaderCircle className={styles.spinner} size={15} /> : <Search size={15} />} {submitting ? "Working" : "Search"}</button></div></div></div>
        <div className={styles.composerFooter}><span id="agent-input-help"><CornerDownLeft size={12} /> Enter to search · Shift + Enter for a new line</span>{usage ? <span>{usage.remaining === null ? `${usage.used} AI queries used this month` : `${usage.remaining} AI queries left this month`}</span> : <span>Searches use your plan’s AI allowance</span>}</div>
      </form>
    </section>
    <footer className={styles.footer}><ShieldCheck size={14} /><p>Each question starts a fresh search. This page’s session is not saved across reloads. No messages or invitations are sent automatically.</p><Link href="/settings?tab=privacy">Privacy settings <ArrowRight size={12} /></Link></footer>
    <p role="status" className={announcement ? styles.announcement : "sr-only"}>{announcement}</p>
    {resetOpen ? <ResourceDialog title="Start a new search?" description="Clear the questions, results and draft on this page. This does not delete server audit records or reset your AI allowance." onClose={() => setResetOpen(false)}>
      <div className={styles.dialogActions}><button type="button" className={styles.secondaryButton} onClick={() => setResetOpen(false)}>Keep searching</button><button type="button" className={styles.sendButton} onClick={clearSession}>Clear this session</button></div>
    </ResourceDialog> : null}
  </div>;
}
