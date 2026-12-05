"use client";

import { FormEvent, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { z } from "zod";
import { ArrowLeft, ArrowUpRight, BriefcaseBusiness, CalendarDays, CheckCircle2, Globe2, MapPin, Pencil, Send, Users, Wallet } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { Button, EmptyState, LoadingState, Tag } from "./ui";
import { OpportunityEditor, type EditableOpportunity } from "./resource-editors";
import styles from "./opportunity-detail.module.css";

type Application = { id: string; status: string; message?: string | null; appliedAt: string; user?: { id: string; profile?: { firstName?: string | null; lastName?: string | null; headline?: string | null } } };
type Opportunity = EditableOpportunity & { owner: boolean; status: string; applications: Application[] };
const appliedResponseSchema = z.object({ application: z.object({
  id: z.string().trim().min(1).max(256), opportunityId: z.string().trim().min(1).max(256),
  status: z.literal("APPLIED"), appliedAt: z.string().datetime({ offset: true }),
  message: z.string().max(2000).nullable().optional(),
}) });

function formatBudget(opportunity: EditableOpportunity) {
  const format = (value: string | number) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return null;
    const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(amount);
    return opportunity.currency ? `${opportunity.currency.toUpperCase()} ${number}` : number;
  };
  const minimum = opportunity.budgetMin != null ? format(opportunity.budgetMin) : null;
  const maximum = opportunity.budgetMax != null ? format(opportunity.budgetMax) : null;
  if (minimum && maximum) return minimum === maximum ? minimum : `${minimum} – ${maximum}`;
  if (minimum) return `From ${minimum}`;
  if (maximum) return `Up to ${maximum}`;
  return null;
}

export function OpportunityDetail({ opportunityId, embedded = false, onUpdated, onApplied }: { opportunityId: string; embedded?: boolean; onUpdated?: () => void; onApplied?: (opportunityId: string) => void }) {
  const headingId = useId();
  const aboutHeadingId = `${headingId}-about`;
  const applicationsHeadingId = `${headingId}-applications`;
  const messageLimitId = `${headingId}-message-limit`;
  const Title = embedded ? "h2" : "h1";
  const SectionHeading = embedded ? "h3" : "h2";
  const Subheading = embedded ? "h4" : "h3";
  const [now] = useState(() => Date.now());
  const [opportunity, setOpportunity] = useState<Opportunity | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [applicationsError, setApplicationsError] = useState("");
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refresh, setRefresh] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  const endpoint = `/api/opportunities/${encodeURIComponent(opportunityId)}`;
  useEffect(() => () => { mutation.current?.abort(); mutation.current = null; }, [endpoint]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { opportunity: item } = await apiRequest<{ opportunity: Opportunity }>(endpoint);
        if (active) { setOpportunity(item); setLoadError(""); }
        if (item.owner) {
          try {
            const incoming = await apiRequest<{ applications: Application[] }>(`${endpoint}/applications`);
            if (active) { setApplications(incoming.applications); setApplicationsError(""); }
          } catch { if (active) setApplicationsError("Applications could not be loaded. Your listing is still available."); }
        }
      } catch (requestError) {
        if (active) setLoadError(requestError instanceof NexusApiError ? requestError.message : "This opportunity could not be loaded.");
      } finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [endpoint, refresh]);

  async function mutate(path: string, method: string, body: unknown, success: string) {
    if (busy || mutation.current) return;
    const controller = new AbortController(); mutation.current = controller;
    const submittedMessage = message;
    setBusy(true); setError(""); setNotice("");
    try {
      const payload = await apiRequest<unknown>(path, { method, body: JSON.stringify(body), signal: controller.signal });
      if (controller.signal.aborted || mutation.current !== controller) return;
      if (path === `${endpoint}/apply` && method === "POST") {
        const parsed = appliedResponseSchema.safeParse(payload);
        if (!parsed.success || parsed.data.application.opportunityId !== opportunityId) throw new NexusApiError("The application could not be confirmed. Refresh this listing to check its status before trying again.", 502, "INVALID_APPLICATION_RESPONSE");
        setOpportunity((current) => current ? { ...current, applications: [parsed.data.application] } : current);
        onApplied?.(opportunityId);
      }
      setNotice(success); setRefresh((value) => value + 1); setMessage((current) => current === submittedMessage ? "" : current);
      onUpdated?.();
    } catch (requestError) { if (!controller.signal.aborted && mutation.current === controller) setError(requestError instanceof NexusApiError ? requestError.message : "This change could not be saved."); }
    finally { if (mutation.current === controller) { mutation.current = null; setBusy(false); } }
  }

  function apply(event: FormEvent) { event.preventDefault(); void mutate(`${endpoint}/apply`, "POST", { message: message.trim() || undefined }, "Your application has been sent."); }
  if (loading) return <LoadingState label="Loading opportunity…" />;
  if (loadError || !opportunity) return <EmptyState title="Opportunity unavailable" description={loadError || "This listing is unavailable."} action={<Button onClick={() => { setLoading(true); setRefresh((value) => value + 1); }}>Try again</Button>} />;
  const ownApplication = opportunity.applications[0];
  const accepting = opportunity.status === "OPEN" && (!opportunity.deadline || new Date(opportunity.deadline).getTime() > now);
  const budget = formatBudget(opportunity);
  return <div className={`opportunity-detail-page ${styles.page}${embedded ? ` ${styles.embedded}` : ""}`}>
    {!embedded ? <Link className={styles.back} href="/opportunities"><ArrowLeft size={16} aria-hidden="true" /> All opportunities</Link> : null}
    <header className={styles.hero}>
      <div className={styles.heroTop}>
        <span className={styles.opportunityType}><BriefcaseBusiness size={17} aria-hidden="true" />{opportunity.type.replaceAll("_", " ")}</span>
        <Tag tone={accepting ? "blue" : "neutral"}>{opportunity.status}</Tag>
      </div>
      <Title>{opportunity.title}</Title>
      <div className={styles.heroBottom}>
        <div className={styles.location}>
          {opportunity.remote ? <span><Globe2 size={16} aria-hidden="true" /> Remote welcome</span> : null}
          {opportunity.location ? <span><MapPin size={16} aria-hidden="true" />{opportunity.location}</span> : !opportunity.remote ? <span><MapPin size={16} aria-hidden="true" /> Location flexible</span> : null}
        </div>
        {opportunity.owner ? <Button variant="secondary" disabled={busy} onClick={() => setEditing(true)}><Pencil size={15} aria-hidden="true" /> Edit opportunity</Button> : null}
      </div>
    </header>
    {error ? <div className="form-notice error" role="alert">{error}</div> : null}
    {notice ? <div className="form-notice success" role="status">{notice}</div> : null}
    <div className={styles.layout}>
      <section className={styles.about} aria-labelledby={aboutHeadingId}>
        <div className={styles.sectionHeading}><SectionHeading id={aboutHeadingId}>About this opportunity</SectionHeading>{!embedded ? <p>A clear picture of what you could work on together.</p> : null}</div>
        <p className={styles.description}>{opportunity.description}</p>
        {opportunity.skills.length ? <div className={styles.skills}><Subheading>Skills you can bring</Subheading><div>{opportunity.skills.map(({ skill }) => <Tag key={skill.name}>{skill.name}</Tag>)}</div></div> : null}
        {budget || opportunity.deadline ? <dl className={styles.facts}>
          {budget ? <div><dt><Wallet size={17} aria-hidden="true" /> Budget</dt><dd>{budget}</dd></div> : null}
          {opportunity.deadline ? <div><dt><CalendarDays size={17} aria-hidden="true" /> Application deadline</dt><dd><time dateTime={opportunity.deadline}>{new Date(opportunity.deadline).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</time></dd></div> : null}
        </dl> : null}
      </section>
      <aside className={styles.actionCard} aria-label={opportunity.owner ? "Manage opportunity" : "Opportunity application"}>
        {opportunity.owner ? <>
          <div className={styles.actionIcon}><BriefcaseBusiness size={21} aria-hidden="true" /></div>
          <div className={styles.sectionHeading}><SectionHeading>Manage your listing</SectionHeading>{!embedded ? <p>Keep the opportunity current as you find the right people.</p> : null}</div>
          <label className={styles.field}><span>Listing status</span><select aria-label="Listing status" value={opportunity.status} disabled={busy} onChange={(event) => void mutate(endpoint, "PATCH", { status: event.target.value }, "Listing status updated.")}>{["OPEN", "PAUSED", "CLOSED", "FILLED", "CANCELLED"].map((status) => <option key={status}>{status}</option>)}</select><small>Only open listings accept new applications.</small></label>
        </> : ownApplication ? <>
          <div className={styles.actionIcon}><CheckCircle2 size={21} aria-hidden="true" /></div>
          <div className={styles.sectionHeading}><SectionHeading>Your application</SectionHeading>{!embedded ? <p>Your latest application status is shown below.</p> : null}</div>
          <div className={styles.applicationState}><Tag tone="blue">{ownApplication.status}</Tag></div>
          {ownApplication.message ? <p className={styles.applicationMessage}>{ownApplication.message}</p> : null}
          {ownApplication.status !== "WITHDRAWN" ? <Button variant="secondary" disabled={busy} onClick={() => void mutate(`${endpoint}/applications/${ownApplication.id}`, "PATCH", { status: "WITHDRAWN" }, "Your application was withdrawn.")}>Withdraw application</Button> : null}
        </> : accepting ? <form className={styles.applyForm} onSubmit={apply}>
          <div className={styles.actionIcon}><Send size={20} aria-hidden="true" /></div>
          <div className={styles.sectionHeading}><SectionHeading>Apply to this opportunity</SectionHeading>{!embedded ? <p>Start with what you can contribute. A thoughtful introduction goes a long way.</p> : null}</div>
          <label className={styles.field}><span>Message to the owner <small>(optional)</small></span><textarea aria-label="Application message" aria-describedby={messageLimitId} rows={embedded ? 4 : 6} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Share relevant experience, availability, and what you can contribute." /></label>
          <small id={messageLimitId} className={styles.characterCount}>{message.length.toLocaleString("en")} / 2,000 characters</small>
          <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send application"}{!busy ? <ArrowUpRight size={16} aria-hidden="true" /> : null}</Button>
        </form> : <>
          <div className={styles.actionIcon}><BriefcaseBusiness size={21} aria-hidden="true" /></div>
          <div className={styles.sectionHeading}><SectionHeading>Applications are closed</SectionHeading><p>This listing is no longer accepting applications.</p></div>
          <Link className="button button-secondary" href="/opportunities">Explore opportunities <ArrowUpRight size={16} aria-hidden="true" /></Link>
        </>}
      </aside>
    </div>
    {opportunity.owner ? <section className={styles.applications} aria-labelledby={applicationsHeadingId}><div className={styles.sectionHeading}><SectionHeading id={applicationsHeadingId}><Users size={20} aria-hidden="true" /> Applications ({applications.length})</SectionHeading>{!embedded ? <p>Review the people interested in moving this opportunity forward.</p> : null}</div>{applicationsError ? <div className="form-notice error" role="alert">{applicationsError}<Button variant="secondary" onClick={() => setRefresh((value) => value + 1)}>Retry applications</Button></div> : applications.length ? <div className={styles.applicantList}>{applications.map((application) => {
      const profile = application.user?.profile;
      const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || "Kinlume member";
      return <article className={styles.applicant} key={application.id}>
        <div className={styles.applicantContent}><div className={styles.applicantIdentity}>
          {application.user ? <Link href={`/profile/${encodeURIComponent(application.user.id)}`}>{name}<ArrowUpRight size={15} aria-hidden="true" /></Link> : <strong>{name}</strong>}
          {profile?.headline ? <p>{profile.headline}</p> : null}
          <small>Applied <time dateTime={application.appliedAt}>{new Date(application.appliedAt).toLocaleString()}</time></small>
        </div><p className={styles.applicationMessage}>{application.message || "No message included."}</p></div>
        <label className={styles.field}><span>Application status</span><select aria-label={`Status for ${name}`} value={application.status} disabled={busy || application.status === "WITHDRAWN"} onChange={(event) => void mutate(`${endpoint}/applications/${application.id}`, "PATCH", { status: event.target.value }, "Application updated and the applicant notified.")}><option value="APPLIED" disabled>APPLIED</option>{["REVIEWING", "SHORTLISTED", "ACCEPTED", "REJECTED"].map((status) => <option key={status}>{status}</option>)}{application.status === "WITHDRAWN" ? <option>WITHDRAWN</option> : null}</select></label>
      </article>;
    })}</div> : <div className={styles.emptyApplications}><Users size={24} aria-hidden="true" /><p>Applications will appear here when members apply to your listing.</p></div>}</section> : null}
    {editing ? <OpportunityEditor opportunity={opportunity} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setNotice("Opportunity updated."); setRefresh((value) => value + 1); onUpdated?.(); }} /> : null}
  </div>;
}
