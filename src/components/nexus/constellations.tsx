"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, LoaderCircle, MessageCircle, Network, Plus, ShieldCheck, Sparkles, UsersRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import styles from "./constellations.module.css";
import { Avatar, Button, EmptyState, LoadingState, PageHeader, Tag } from "./ui";

type ConstellationMember = { userId: string; name: string; initials: string; role: string; reason: string; compatibility: number; status: string };
type ConstellationTask = { id: string; title: string; description?: string; status: string };
type ConstellationRecord = { id: string; creatorId: string; objective: string; generatedReason: string; compatibility: number; status: string; visibility: string; sharedNotes: string; members: ConstellationMember[]; tasks: ConstellationTask[]; messageCount: number; updatedAt?: string };

function parseConstellations(payload: unknown): ConstellationRecord[] {
  if (typeof payload !== "object" || payload === null) return [];
  const root = payload as Record<string, unknown>;
  if (!Array.isArray(root.constellations)) return [];
  return root.constellations.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || typeof value.objective !== "string") return [];
    const members: ConstellationMember[] = Array.isArray(value.members) ? value.members.flatMap((memberItem) => {
      if (typeof memberItem !== "object" || memberItem === null) return [];
      const member = memberItem as Record<string, unknown>;
      const user = typeof member.user === "object" && member.user !== null ? member.user as Record<string, unknown> : null;
      const profile = user && typeof user.profile === "object" && user.profile !== null ? user.profile as Record<string, unknown> : null;
      if (!user || typeof user.id !== "string" || !profile) return [];
      const firstName = typeof profile.firstName === "string" ? profile.firstName : "";
      const lastName = typeof profile.lastName === "string" ? profile.lastName : "";
      const name = `${firstName} ${lastName}`.trim() || "Kinlume member";
      return [{ userId: user.id, name, initials: firstName ? `${firstName[0] ?? ""}${lastName[0] ?? ""}`.toUpperCase() : "K", role: typeof member.role === "string" ? member.role : "Contributor", reason: typeof member.selectionReason === "string" ? member.selectionReason : "Selected for a complementary role.", compatibility: typeof member.compatibility === "number" ? member.compatibility : 0, status: typeof member.status === "string" ? member.status : "PROPOSED" }];
    }) : [];
    const tasks: ConstellationTask[] = Array.isArray(value.tasks) ? value.tasks.flatMap((taskItem) => {
      if (typeof taskItem !== "object" || taskItem === null) return [];
      const task = taskItem as Record<string, unknown>;
      return typeof task.id === "string" && typeof task.title === "string" ? [{ id: task.id, title: task.title, description: typeof task.description === "string" ? task.description : undefined, status: typeof task.status === "string" ? task.status : "TODO" }] : [];
    }) : [];
    const counts = typeof value._count === "object" && value._count !== null ? value._count as Record<string, unknown> : null;
    return [{ id: value.id, creatorId: typeof value.creatorId === "string" ? value.creatorId : "", objective: value.objective, generatedReason: typeof value.generatedReason === "string" ? value.generatedReason : "", compatibility: typeof value.compatibility === "number" ? value.compatibility : 0, status: typeof value.status === "string" ? value.status : "DRAFT", visibility: typeof value.visibility === "string" ? value.visibility : "CONNECTIONS_ONLY", sharedNotes: typeof value.sharedNotes === "string" ? value.sharedNotes : "", members, tasks, messageCount: typeof counts?.messages === "number" ? counts.messages : 0, updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : undefined }];
  });
}

export function ConstellationList() {
  const [items, setItems] = useState<ConstellationRecord[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  useEffect(() => { let active = true; apiRequest<unknown>("/api/constellations").then((payload) => { if (active) { setItems(parseConstellations(payload)); setLoading(false); } }).catch(() => { if (active) { setError("Kinlume could not load your saved constellations."); setLoading(false); } }); return () => { active = false; }; }, []);
  return <div className={styles.page}><PageHeader eyebrow="Purpose-built groups" title="Your constellations." description="Small groups assembled around an objective, with every role and selection reason visible." actions={<Link href="/compiler" className="button button-primary"><Plus size={15} /> Build a constellation</Link>} />{loading ? <div className="card"><LoadingState label="Loading your live constellations…" /></div> : error ? <div className="card"><EmptyState title="Constellations are unavailable." description={error} /></div> : items.length ? <div className="constellation-grid">{items.map((item) => <article className="constellation-card card" key={item.id}><header><Tag tone="violet">{item.status.replaceAll("_", " ")}</Tag><span>{item.compatibility > 0 ? `${Math.round(item.compatibility)}% role coverage` : "Fit developing"}</span></header><h2>{item.objective}</h2><p>{item.generatedReason || "Kinlume assembled these complementary roles around the stated objective."}</p><div className="constellation-members">{item.members.slice(0, 5).map((member, index) => <Avatar key={member.userId} initials={member.initials} name={member.name} accent={["green", "violet", "coral", "blue", "gold"][index % 5]} size="md" />)}<span>{item.members.length} member{item.members.length === 1 ? "" : "s"}</span></div><div className="constellation-stats"><span><CheckCircle2 size={14} /> {item.tasks.length} tasks</span><span><MessageCircle size={14} /> {item.messageCount} messages</span><span><ShieldCheck size={14} /> {item.visibility.replaceAll("_", " ").toLowerCase()}</span></div><Link href={`/constellations/${item.id}`} className="button button-secondary">Open constellation <ArrowRight size={14} /></Link></article>)}</div> : <div className="card"><EmptyState icon={<Network size={24} />} title="No constellation yet." description="Describe an ambition in Human Compiler. Kinlume will show real candidates and visible gaps before you create anything." action={<Link href="/compiler" className="button button-primary">Compile a team</Link>} /></div>}</div>;
}

export function ConstellationDetail({ constellationId }: { constellationId: string }) {
  const [record, setRecord] = useState<ConstellationRecord | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [inviting, setInviting] = useState(false); const [invited, setInvited] = useState(false);
  useEffect(() => { let active = true; apiRequest<unknown>("/api/constellations").then((payload) => { if (!active) return; setRecord(parseConstellations(payload).find((item) => item.id === constellationId) ?? null); setLoading(false); }).catch(() => { if (active) { setError("Kinlume could not load this constellation."); setLoading(false); } }); return () => { active = false; }; }, [constellationId]);
  async function invite() { if (!record) return; const userIds = record.members.filter((member) => member.status === "PROPOSED").map((member) => member.userId); if (!userIds.length) return; setInviting(true); setError(""); try { await apiRequest<unknown>(`/api/constellations/${encodeURIComponent(record.id)}/invite`, { method: "POST", body: JSON.stringify({ userIds }) }); setInvited(true); } catch (requestError: unknown) { setError(requestError instanceof NexusApiError ? requestError.message : "Invitations could not be sent."); } finally { setInviting(false); } }
  if (loading) return <div className="card"><LoadingState label="Loading constellation context…" /></div>;
  if (!record) return <div className="card"><EmptyState title="This constellation is unavailable." description={error || "It may have been removed or you may no longer be a member."} /></div>;
  const hasProposedMembers = record.members.some((member) => member.status === "PROPOSED");
  return <div className={`constellation-detail ${styles.page}`}><Link href="/constellations" className="back-link"><ArrowLeft size={15} /> All constellations</Link><PageHeader eyebrow={`${record.status.replaceAll("_", " ")} · ${record.visibility.replaceAll("_", " ")}`} title={record.objective} description={record.generatedReason} actions={<Button onClick={invite} disabled={inviting || invited || !hasProposedMembers}>{inviting ? <><LoaderCircle className="spin" size={15} /> Inviting…</> : invited ? <><Check size={15} /> Invitations sent</> : hasProposedMembers ? <><UsersRound size={15} /> Invite proposed members</> : "No proposed members"}</Button>} />{error ? <div className="form-notice error">{error}</div> : null}<div className="constellation-detail-grid"><section className="constellation-roster"><h2>Roles and people</h2>{record.members.length ? record.members.map((member, index) => <article className="card" key={member.userId}><Avatar initials={member.initials} name={member.name} accent={["green", "violet", "coral", "blue"][index % 4]} size="lg" /><div><span>{member.role}</span><h3>{member.name}</h3><p>{member.reason}</p><div><Tag>{member.status.toLowerCase()}</Tag>{member.compatibility > 0 ? <Tag tone="green">{Math.round(member.compatibility)}% skill coverage</Tag> : null}</div></div></article>) : <div className="card"><EmptyState title="No grounded members yet." description="Return to Human Compiler and refine the objective or role requirements." /></div>}</section><aside><section className="card constellation-objective"><Network size={19} /><div><span>Shared objective</span><p>{record.objective}</p></div></section><section className="card constellation-task-list"><header><h2>Next steps</h2><CheckCircle2 size={15} /></header>{record.tasks.length ? record.tasks.map((task) => <div key={task.id}><CheckCircle2 size={15} /><span>{task.title}</span><Tag>{task.status.toLowerCase()}</Tag></div>) : <EmptyState title="No tasks yet." description="Once members accept, turn the objective into the first shared steps." />}</section><section className="card facilitator-card"><Sparkles size={18} /><div><h3>AI facilitator</h3><p>Summaries and blocker detection activate when this constellation has real discussion.</p></div></section></aside></div></div>;
}
