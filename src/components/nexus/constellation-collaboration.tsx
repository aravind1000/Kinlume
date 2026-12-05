"use client";

import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, CheckCircle2, LoaderCircle, MessageCircle, Network, Plus, Save, Send, ShieldCheck, Sparkles, UsersRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import styles from "./constellations.module.css";
import { Avatar, Button, EmptyState, LoadingState, PageHeader, Tag } from "./ui";
import { useEngagementInvalidation, useEngagementStream } from "./use-engagement-stream";

type Member = { userId: string; name: string; initials: string; role: string; reason: string; compatibility: number; status: string };
type Task = { id: string; title: string; status: string };
type RecordView = { id: string; creatorId: string; objective: string; reason: string; status: string; visibility: string; notes: string; members: Member[]; tasks: Task[] };
type ChatMessage = { id: string; body: string; sender: string; createdAt: string };
type Facilitator = { summary: string; blockers: string[]; nextStep: string; questions: string[]; messages: number; tasks: number };

function object(value: unknown): Record<string, unknown> | null { return typeof value === "object" && value !== null ? value as Record<string, unknown> : null; }
function strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }

function parseRecord(payload: unknown, id: string): RecordView | null {
  const root = object(payload);
  const value = root && Array.isArray(root.constellations) ? object(root.constellations.find((item) => object(item)?.id === id)) : null;
  if (!value || typeof value.id !== "string" || typeof value.objective !== "string") return null;
  const members: Member[] = Array.isArray(value.members) ? value.members.flatMap((item) => {
    const member = object(item); const user = object(member?.user); const profile = object(user?.profile);
    if (!member || !user || typeof user.id !== "string") return [];
    const firstName = typeof profile?.firstName === "string" ? profile.firstName : "";
    const lastName = typeof profile?.lastName === "string" ? profile.lastName : "";
    const name = `${firstName} ${lastName}`.trim() || "Kinlume member";
    return [{ userId: user.id, name, initials: firstName ? `${firstName[0] ?? ""}${lastName[0] ?? ""}`.toUpperCase() : "K", role: typeof member.role === "string" ? member.role : "Contributor", reason: typeof member.selectionReason === "string" ? member.selectionReason : "Selected for a complementary role.", compatibility: typeof member.compatibility === "number" ? member.compatibility : 0, status: typeof member.status === "string" ? member.status : "PROPOSED" }];
  }) : [];
  const tasks: Task[] = Array.isArray(value.tasks) ? value.tasks.flatMap((item) => { const task = object(item); return task && typeof task.id === "string" && typeof task.title === "string" ? [{ id: task.id, title: task.title, status: typeof task.status === "string" ? task.status : "TODO" }] : []; }) : [];
  return { id: value.id, creatorId: typeof value.creatorId === "string" ? value.creatorId : "", objective: value.objective, reason: typeof value.generatedReason === "string" ? value.generatedReason : "", status: typeof value.status === "string" ? value.status : "DRAFT", visibility: typeof value.visibility === "string" ? value.visibility : "CONNECTIONS_ONLY", notes: typeof value.sharedNotes === "string" ? value.sharedNotes : "", members, tasks };
}

function parseMessages(payload: unknown): ChatMessage[] {
  const root = object(payload); const source = root && Array.isArray(root.messages) ? root.messages : root?.message ? [root.message] : [];
  return source.flatMap((item) => {
    const message = object(item); const sender = object(message?.sender); const profile = object(sender?.profile);
    if (!message || typeof message.id !== "string" || typeof message.body !== "string") return [];
    const name = [profile?.firstName, profile?.lastName].filter((part): part is string => typeof part === "string").join(" ") || "You";
    return [{ id: message.id, body: typeof message.sanitizedBody === "string" ? message.sanitizedBody : message.body, sender: name, createdAt: typeof message.createdAt === "string" ? message.createdAt : new Date().toISOString() }];
  });
}

function parseFacilitator(payload: unknown): Facilitator | null {
  const result = object(object(payload)?.facilitator); const summary = object(result?.summary); const counts = object(result?.sourceCounts);
  if (!result || !summary || typeof summary.summary !== "string") return null;
  return { summary: summary.summary, blockers: strings(result.blockers), nextStep: typeof result.proposedNextStep === "string" ? result.proposedNextStep : "Agree on one concrete next step.", questions: strings(summary.unansweredQuestions), messages: typeof counts?.messages === "number" ? counts.messages : 0, tasks: typeof counts?.tasks === "number" ? counts.tasks : 0 };
}

export function ConstellationDetail({ constellationId }: { constellationId: string }) {
  const router = useRouter();
  const engagement = useEngagementStream();
  const [viewerId, setViewerId] = useState("");
  const [record, setRecord] = useState<RecordView | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [notes, setNotes] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [messageDraft, setMessageDraft] = useState("");
  const [facilitator, setFacilitator] = useState<Facilitator | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [collaborationUnavailable, setCollaborationUnavailable] = useState(false);
  const [engagementRevision, setEngagementRevision] = useState(0);
  const messageRevision = useRef(0);
  const loadGeneration = useRef(0);
  const pendingMessageMutation = useRef<{ constellationId: string; body: string; id: string } | null>(null);
  useEngagementInvalidation(["constellation.changed", "resource.revoked", "reset"], () => {
    setEngagementRevision((value) => value + 1);
  });

  useEffect(() => {
    let active = true;
    loadGeneration.current += 1;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    Promise.all([apiRequest<unknown>("/api/constellations", { signal }), apiRequest<unknown>("/api/me", { signal })]).then(async ([list, own]) => {
      if (!active) return;
      const current = parseRecord(list, constellationId);
      const ownUser = object(object(own)?.user);
      const id = typeof ownUser?.id === "string" ? ownUser.id : "";
      const canCollaborate = Boolean(current && (current.creatorId === id || current.members.some((member) => member.userId === id && member.status === "ACCEPTED")));
      const initialMessages = canCollaborate ? parseMessages(await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(constellationId)}/messages?limit=80`, { signal })) : [];
      if (!active) return;
      setViewerId(id); setRecord(current); setNotes(current?.notes ?? "");
      setMessages(initialMessages); setMessageDraft(""); setTaskTitle(""); setBusy(""); pendingMessageMutation.current = null;
      setCollaborationUnavailable(false); setSyncError(""); setError(""); setLoading(false);
    }).catch((requestError: unknown) => { if (active) { setRecord(null); setMessages([]); setError(requestError instanceof NexusApiError ? requestError.message : "Kinlume could not load this constellation."); setLoading(false); } });
    return () => { active = false; loadGeneration.current += 1; controller.abort(); };
  }, [constellationId]);

  const isCreator = record?.creatorId === viewerId;
  const membership = record?.members.find((member) => member.userId === viewerId);
  const canCollaborate = Boolean(record?.id === constellationId && !collaborationUnavailable && (isCreator || membership?.status === "ACCEPTED"));
  const fail = (requestError: unknown, fallback: string) => setError(requestError instanceof NexusApiError ? requestError.message : fallback);

  useEffect(() => {
    if (loading || !canCollaborate) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const schedule = () => { if (!stopped && engagement.fallbackActive) timer = setTimeout(() => { void refresh(); }, 5000); };
    async function refresh() {
      if (stopped || inFlight) return;
      if (timer) clearTimeout(timer);
      if (document.visibilityState === "hidden") { schedule(); return; }
      inFlight = true;
      const revision = messageRevision.current;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const payload = await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(constellationId)}/messages?limit=80`, { signal });
        if (stopped) return;
        // A snapshot started before a successful send must not remove that post.
        if (revision === messageRevision.current) {
          const next = parseMessages(payload);
          setMessages((current) => JSON.stringify(current) === JSON.stringify(next) ? current : next);
        }
        setSyncError("");
      } catch (requestError: unknown) {
        if (stopped) return;
        if (requestError instanceof NexusApiError && [401, 403, 404].includes(requestError.status)) {
          setMessages([]); setCollaborationUnavailable(true);
          setSyncError("Access to this discussion is no longer available. Reload the page to check your membership or sign in again.");
          stopped = true;
        } else setSyncError("New messages could not be refreshed. Your draft is saved here; Kinlume will retry automatically.");
      } finally { inFlight = false; schedule(); }
    }
    const onFocus = () => { if (engagement.fallbackActive) void refresh(); };
    const onVisibility = () => { if (engagement.fallbackActive && document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    if (engagementRevision > 0) void refresh();
    else schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      controller.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [canCollaborate, constellationId, engagement.fallbackActive, engagementRevision, loading]);

  async function invite() {
    if (!record) return; const userIds = record.members.filter(({ status }) => status === "PROPOSED").map(({ userId }) => userId); if (!userIds.length) return;
    setBusy("invite"); setError("");
    try { await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/invite`, { method: "POST", body: JSON.stringify({ userIds }) }); setRecord({ ...record, status: "INVITING", members: record.members.map((member) => userIds.includes(member.userId) ? { ...member, status: "INVITED" } : member) }); }
    catch (requestError: unknown) { fail(requestError, "Invitations could not be sent."); } finally { setBusy(""); }
  }

  async function respond(accept: boolean) {
    if (!record) return; setBusy("respond"); setError("");
    try { await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/respond`, { method: "POST", body: JSON.stringify({ accept }) }); if (!accept) { router.push("/constellations"); return; } setRecord({ ...record, status: "ACTIVE", members: record.members.map((member) => member.userId === viewerId ? { ...member, status: "ACCEPTED" } : member) }); }
    catch (requestError: unknown) { fail(requestError, "Your invitation response could not be saved."); } finally { setBusy(""); }
  }

  async function addTask(event: FormEvent) {
    event.preventDefault(); if (!record || !taskTitle.trim()) return; setBusy("task"); setError("");
    try { const payload = object(await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/tasks`, { method: "POST", body: JSON.stringify({ title: taskTitle.trim() }) })); const task = object(payload?.task); if (task && typeof task.id === "string" && typeof task.title === "string") setRecord({ ...record, tasks: [...record.tasks, { id: task.id, title: task.title, status: typeof task.status === "string" ? task.status : "TODO" }] }); setTaskTitle(""); }
    catch (requestError: unknown) { fail(requestError, "The task could not be created."); } finally { setBusy(""); }
  }

  async function updateTask(taskId: string, status: string) {
    if (!record) return; setError("");
    try { await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body: JSON.stringify({ status }) }); setRecord({ ...record, tasks: record.tasks.map((task) => task.id === taskId ? { ...task, status } : task) }); }
    catch (requestError: unknown) { fail(requestError, "The task status could not be updated."); }
  }

  async function saveNotes() {
    if (!record) return; setBusy("notes"); setError("");
    try { await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/notes`, { method: "PATCH", body: JSON.stringify({ sharedNotes: notes.trim() || null }) }); setRecord({ ...record, notes: notes.trim() }); }
    catch (requestError: unknown) { fail(requestError, "Shared notes could not be saved."); } finally { setBusy(""); }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault(); if (!record || !canCollaborate || !messageDraft.trim() || busy === "message") return;
    const submittedDraft = messageDraft;
    const body = submittedDraft.trim();
    const pending = pendingMessageMutation.current;
    const clientMutationId = pending && pending.constellationId === record.id && pending.body === body
      ? pending.id
      : crypto.randomUUID();
    pendingMessageMutation.current = { constellationId: record.id, body, id: clientMutationId };
    const generation = loadGeneration.current;
    messageRevision.current += 1;
    setBusy("message"); setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/messages`, { method: "POST", body: JSON.stringify({ body, clientMutationId }) });
      if (generation !== loadGeneration.current) return;
      messageRevision.current += 1;
      setMessages((current) => [...new Map([...current, ...parseMessages(payload)].map((message) => [message.id, message])).values()]);
      setMessageDraft((current) => current === submittedDraft ? "" : current);
      if (pendingMessageMutation.current?.id === clientMutationId) pendingMessageMutation.current = null;
    } catch (requestError: unknown) { if (generation === loadGeneration.current) fail(requestError, "The constellation message could not be sent."); }
    finally { if (generation === loadGeneration.current) setBusy(""); }
  }

  async function facilitate() {
    if (!record) return; setBusy("facilitator"); setError("");
    try { setFacilitator(parseFacilitator(await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/facilitator`, { method: "POST" }))); }
    catch (requestError: unknown) { fail(requestError, "The facilitator could not review this discussion."); } finally { setBusy(""); }
  }

  if (loading || record && record.id !== constellationId) return <div className="card"><LoadingState label="Loading constellation context…" /></div>;
  if (!record) return <div className="card"><EmptyState title="This constellation is unavailable." description={error || "It may have been removed or you may no longer be a member."} /></div>;

  const hasProposedMembers = record.members.some(({ status }) => status === "PROPOSED");
  const actions = isCreator
    ? <Button onClick={invite} disabled={busy === "invite" || !hasProposedMembers}>{busy === "invite" ? <><LoaderCircle className="spin" size={15} /> Inviting…</> : hasProposedMembers ? <><UsersRound size={15} /> Invite proposed members</> : "No proposed members"}</Button>
    : membership?.status === "INVITED" ? <div className="inline-actions"><Button variant="secondary" onClick={() => respond(false)} disabled={busy === "respond"}>Decline</Button><Button onClick={() => respond(true)} disabled={busy === "respond"}>{busy === "respond" ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Accept invitation</Button></div> : undefined;

  return <div className={`constellation-detail ${styles.page}`}><Link href="/constellations" className="back-link"><ArrowLeft size={15} /> All constellations</Link><PageHeader eyebrow={`${record.status.replaceAll("_", " ")} · ${record.visibility.replaceAll("_", " ")}`} title={record.objective} description={record.reason} actions={actions} />
    {error ? <div className="form-notice error" role="alert">{error}</div> : null}{membership?.status === "INVITED" ? <div className="form-notice"><ShieldCheck size={16} /> Accept before shared notes, tasks, or discussion become available.</div> : null}
    {syncError ? <div className="form-notice error" role="alert">{syncError}</div> : null}
    <div className="constellation-detail-grid"><section className="constellation-roster"><h2>Roles and people</h2>{record.members.length ? record.members.map((member, index) => <article className="card" key={member.userId}><Avatar initials={member.initials} name={member.name} accent={["green", "violet", "coral", "blue"][index % 4]} size="lg" /><div><span>{member.role}</span><h3>{member.name}</h3><p>{member.reason}</p><div><Tag>{member.status.toLowerCase()}</Tag>{member.compatibility ? <Tag tone="green">{Math.round(member.compatibility)}% skill coverage</Tag> : null}</div></div></article>) : <div className="card"><EmptyState title="No grounded members yet." description="Return to Human Compiler and refine the objective." /></div>}
      {canCollaborate ? <section className="card constellation-discussion"><header><div><h2>Group discussion</h2><p>Purpose-bound context for this team.</p></div><MessageCircle size={18} /></header><div className="constellation-message-stream">{messages.length ? messages.map((message) => <article key={message.id}><strong>{message.sender}</strong><p>{message.body}</p><small>{new Date(message.createdAt).toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</small></article>) : <EmptyState title="No discussion yet." description="Start with a concrete question, decision, or offer." />}</div><form onSubmit={sendMessage}><textarea aria-label="Group message" value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} rows={3} maxLength={8000} placeholder="Share useful context with the group…" /><Button type="submit" disabled={busy === "message" || !messageDraft.trim()}>{busy === "message" ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />} Send</Button></form></section> : null}</section>
      <aside><section className="card constellation-objective"><Network size={19} /><div><span>Shared objective</span><p>{record.objective}</p></div></section>{canCollaborate ? <><section className="card constellation-notes"><header><h2>Shared notes</h2><button type="button" onClick={saveNotes} disabled={busy === "notes"} aria-label="Save shared notes">{busy === "notes" ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}</button></header><textarea aria-label="Shared notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={6} maxLength={20000} placeholder="Decisions, links, and working context…" /></section>
        <section className="card constellation-task-list"><header><h2>Next steps</h2><CheckCircle2 size={16} /></header>{record.tasks.length ? record.tasks.map((task) => <div key={task.id}><CheckCircle2 size={15} /><span>{task.title}</span><select aria-label={`Status for ${task.title}`} value={task.status} onChange={(event) => updateTask(task.id, event.target.value)}><option value="TODO">To do</option><option value="IN_PROGRESS">In progress</option><option value="BLOCKED">Blocked</option><option value="DONE">Done</option></select></div>) : <EmptyState title="No tasks yet." description="Turn the objective into the first shared step." />}<form className="constellation-task-form" onSubmit={addTask}><input aria-label="New task" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} maxLength={240} placeholder="Add a concrete next step" /><Button type="submit" aria-label="Add task" disabled={busy === "task" || !taskTitle.trim()}>{busy === "task" ? <LoaderCircle className="spin" size={14} /> : <Plus size={14} />}</Button></form></section>
        <section className="card facilitator-card constellation-facilitator"><Sparkles size={18} /><div><h3>AI facilitator</h3><p>Review only this group&apos;s grounded messages and tasks.</p><Button variant="secondary" onClick={facilitate} disabled={busy === "facilitator"}>{busy === "facilitator" ? <><LoaderCircle className="spin" size={14} /> Reviewing…</> : "Summarize and unblock"}</Button></div>{facilitator ? <div className="facilitator-result"><small>Based on {facilitator.messages} messages and {facilitator.tasks} tasks</small><p>{facilitator.summary}</p><strong>Suggested next step</strong><p>{facilitator.nextStep}</p>{facilitator.blockers.length ? <><strong>Blockers</strong><ul>{facilitator.blockers.map((value) => <li key={value}>{value}</li>)}</ul></> : null}{facilitator.questions.length ? <><strong>Open questions</strong><ul>{facilitator.questions.map((value) => <li key={value}>{value}</li>)}</ul></> : null}</div> : null}</section></> : null}</aside></div>
  </div>;
}
