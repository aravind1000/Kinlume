"use client";
import { FormEvent, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Check, LoaderCircle, UserPlus, UsersRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button, LoadingState, Tag } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import styles from "./circle-member-manager.module.css";

type Member = { id: string; userId: string; role: string; status: string; invitedAt?: string | null; user: { id: string; name: string } };

export function CircleMemberManager({ circleId, onChange }: { circleId: string; onChange: () => void }) {
  return <CircleMemberList key={circleId} circleId={circleId} onChange={onChange} />;
}

function CircleMemberList({ circleId, onChange }: { circleId: string; onChange: () => void }) {
  const inviteId = useId();
  const [members, setMembers] = useState<Member[]>([]);
  const [identifier, setIdentifier] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<{ kind: "invite" | "approve" | "remove"; id?: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<"all" | "active" | "pending">("all");
  const [removal, setRemoval] = useState<Member | null>(null);
  const [removalError, setRemovalError] = useState("");
  const inviteInput = useRef<HTMLInputElement>(null);
  const focusAfterRemoval = useRef(false);
  const mutationController = useRef<AbortController | null>(null);
  const mutationLock = useRef(false);
  const endpoint = `/api/circles/${encodeURIComponent(circleId)}/members`;

  useEffect(() => () => { mutationController.current?.abort(); mutationController.current = null; mutationLock.current = false; }, []);
  useEffect(() => {
    if (removal || busy || !focusAfterRemoval.current) return;
    focusAfterRemoval.current = false;
    let active = true;
    // Wait until the dialog has unmounted and run its original-focus cleanup.
    queueMicrotask(() => { if (active) inviteInput.current?.focus(); });
    return () => { active = false; };
  }, [removal, busy]);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ members: Member[] }>(endpoint, { signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) setMembers(payload.members); })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setMembers([]);
        setLoadError(requestError instanceof NexusApiError ? requestError.message : "Members could not be loaded.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, refresh]);

  async function mutate(kind: "invite" | "approve" | "remove", member?: Member) {
    if (mutationLock.current || loading || loadError) return;
    if (kind === "invite" ? !identifier.trim() : !member || member.role === "OWNER") return;
    if (kind === "approve" && (member?.status !== "PENDING" || member.invitedAt)) return;
    const controller = new AbortController();
    mutationController.current = controller; mutationLock.current = true;
    setBusy({ kind, id: member?.id }); setActionError(""); setRemovalError(""); setNotice("");
    try {
      const result = await apiRequest<{ member: { id: string; status: string } }>(kind === "invite" ? endpoint : `${endpoint}/${encodeURIComponent(member!.id)}`, {
        method: kind === "invite" ? "POST" : "PATCH",
        body: JSON.stringify(kind === "invite" ? { identifier: identifier.trim() } : { approve: kind === "approve" }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const validStatus = kind === "invite" ? ["PENDING", "ACTIVE"].includes(result.member?.status) : kind === "approve" ? result.member?.status === "ACTIVE" : ["REMOVED", "LEFT"].includes(result.member?.status);
      if (!result.member?.id || !validStatus || (member && result.member.id !== member.id)) throw new Error("Unexpected membership response");
      if (kind === "invite") {
        setIdentifier("");
        setNotice(result.member.status === "ACTIVE" ? "This person is already a member of this Circle." : "Invitation recorded. New invitees must accept before joining.");
      } else if (kind === "approve") {
        setMembers((current) => current.map((item) => item.id === member!.id ? { ...item, status: "ACTIVE", invitedAt: null } : item));
        setNotice("Join request approved.");
      } else {
        setMembers((current) => current.filter((item) => item.id !== member!.id));
        focusAfterRemoval.current = true;
        setRemoval(null);
        setNotice(member?.status === "ACTIVE" ? "Member removed from this Circle." : member?.invitedAt ? "Invitation removed." : "Join request removed.");
      }
      setLoading(true); setLoadError(""); setRefresh((value) => value + 1); onChange();
    } catch (requestError: unknown) {
      if (controller.signal.aborted) return;
      const message = requestError instanceof NexusApiError ? requestError.message : "Membership could not be confirmed. Refresh the member list before trying again.";
      if (kind === "remove") setRemovalError(message); else setActionError(message);
    } finally {
      if (mutationController.current === controller) { mutationController.current = null; mutationLock.current = false; }
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  function invite(event: FormEvent) { event.preventDefault(); void mutate("invite"); }
  const disabled = Boolean(busy) || loading || Boolean(loadError);
  const active = members.filter((member) => member.status === "ACTIVE");
  const pending = members.filter((member) => member.status === "PENDING");
  const visible = filter === "active" ? active : filter === "pending" ? pending : members;

  return <section className={styles.manager} aria-labelledby={`${inviteId}-title`}>
    <header className={styles.header}><div><h2 id={`${inviteId}-title`}>Manage members</h2><p>Invite people, review requests, and manage Circle access.</p></div><UsersRound size={20} aria-hidden="true" /></header>
    <form className={styles.invite} onSubmit={invite}>
      <label htmlFor={inviteId}>Member email or user ID</label>
      <div><input ref={inviteInput} id={inviteId} required maxLength={254} value={identifier} onChange={(event) => setIdentifier(event.target.value)} disabled={Boolean(busy)} aria-describedby={`${inviteId}-hint`} autoComplete="off" /><Button type="submit" disabled={disabled || !identifier.trim()}>{busy?.kind === "invite" ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <UserPlus size={15} aria-hidden="true" />}Invite member</Button></div>
      <small id={`${inviteId}-hint`}>Invited people choose whether to join. An invitation does not grant access.</small>
    </form>
    {notice ? <div className={`form-notice success ${styles.notice}`} role="status">{notice}</div> : null}
    {actionError ? <div className={`form-notice error ${styles.notice}`} role="alert">{actionError}</div> : null}
    {loadError ? <div className={`form-notice error ${styles.notice}`} role="alert"><span>{loadError}</span><Button type="button" variant="quiet" onClick={() => { setLoading(true); setLoadError(""); setRefresh((value) => value + 1); }}>Retry members</Button></div> : null}
    <div className={styles.filters} role="group" aria-label="Filter circle members">
      {([{ value: "all", label: "All", count: members.length }, { value: "active", label: "Members", count: active.length }, { value: "pending", label: "Pending", count: pending.length }] as const).map((item) => <button type="button" key={item.value} aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>{item.label}{!loading && !loadError ? <span>{item.count}</span> : null}</button>)}
    </div>
    <div className={styles.members} aria-busy={loading}>
      {loading && !members.length ? <LoadingState label="Loading members…" /> : visible.map((member) => <article className={styles.member} key={member.id} aria-label={member.user.name}>
        <div className={styles.identity}><Link href={`/profile/${encodeURIComponent(member.user.id)}`}>{member.user.name}</Link><span className={styles.badge} data-pending={member.status === "PENDING"}>{member.status === "PENDING" ? member.invitedAt ? "Invitation pending" : "Access requested" : member.role === "OWNER" ? "Owner" : "Member"}</span></div>
        {member.role !== "OWNER" ? <div className={styles.actions}>
          {member.status === "PENDING" && !member.invitedAt ? <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => void mutate("approve", member)}>{busy?.kind === "approve" && busy.id === member.id ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}Approve request</Button> : null}
          <Button type="button" size="sm" variant="quiet" disabled={disabled} onClick={() => { setRemoval(member); setRemovalError(""); }}>{member.status === "ACTIVE" ? "Remove member" : "Remove request or invitation"}</Button>
        </div> : null}
      </article>)}
      {!loading && !loadError && !visible.length ? <p className={styles.empty}>{filter === "pending" ? "No pending requests or invitations." : "No members to show in this view."}</p> : null}
    </div>
    {removal ? <ResourceDialog title={removal.status === "ACTIVE" ? "Remove member?" : removal.invitedAt ? "Remove invitation?" : "Remove join request?"} description={removal.status === "ACTIVE" ? "This person will lose access to the Circle and its conversation." : "This removes the pending request or invitation without granting Circle access."} busy={busy?.kind === "remove"} onClose={() => { if (!mutationLock.current) setRemoval(null); }}>
      <div className={`resource-form ${styles.confirmation}`}><p>{removal.status === "ACTIVE" ? "Remove" : "Remove the pending access for"} <strong>{removal.user.name}</strong> from this Circle?</p>
        {removalError ? <div className="form-notice error" role="alert">{removalError}</div> : null}
        <footer><Button type="button" variant="quiet" disabled={Boolean(busy)} onClick={() => setRemoval(null)}>Cancel</Button><Button type="button" variant="danger" disabled={Boolean(busy)} onClick={() => void mutate("remove", removal)}>{busy?.kind === "remove" ? <><LoaderCircle size={15} className="spin" aria-hidden="true" />Removing…</> : "Confirm removal"}</Button></footer>
      </div>
    </ResourceDialog> : null}
  </section>;
}

export function CircleInvitations() {
  const [items, setItems] = useState<{ id: string; circleId: string; invitedAt?: string | null; circle: { name: string } }[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => { let active = true; apiRequest<{ invitations: typeof items }>("/api/circles/invitations").then((payload) => { if (active) { setItems(payload.invitations); setError(""); } }).catch(() => { if (active) setError("Circle invitations could not be loaded."); }); return () => { active = false; }; }, [refresh]);
  if (error) return <section className="card resource-form"><p role="alert">{error}</p><Button variant="secondary" onClick={() => setRefresh((value) => value + 1)}>Retry invitations</Button></section>;
  if (!items.length) return null;
  return <section className="card resource-form"><h2>Invitations and requests</h2>{items.map((item) => <div key={item.id}><Link className="button button-secondary" href={`/circles/${encodeURIComponent(item.circleId)}`}>{item.circle.name}</Link><Tag>{item.invitedAt ? "Invitation to review" : "Awaiting owner approval"}</Tag></div>)}</section>;
}
