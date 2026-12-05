"use client";

import { useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import Link from "next/link";
import { Bookmark, BriefcaseBusiness, Check, GraduationCap, Handshake, Layers3, LoaderCircle, Sparkles, UsersRound } from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import type { OpportunitySummary } from "./types";
import styles from "./opportunity-list-item.module.css";

const desktopQuery = "(min-width: 960px)";

function subscribeToDesktop(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(desktopQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function desktopSnapshot() {
  return typeof window.matchMedia === "function" && window.matchMedia(desktopQuery).matches;
}

function serverSnapshot() { return false; }

function CategoryIcon({ type }: { type: string }) {
  switch (type.toUpperCase()) {
    case "MENTORSHIP":
    case "LEARNING": return <GraduationCap size={23} strokeWidth={1.7} />;
    case "COFOUNDER": return <UsersRound size={23} strokeWidth={1.7} />;
    case "COLLABORATION": return <Handshake size={23} strokeWidth={1.7} />;
    case "PROJECT": return <Layers3 size={23} strokeWidth={1.7} />;
    default: return <BriefcaseBusiness size={23} strokeWidth={1.7} />;
  }
}

export type OpportunityListItemProps = {
  opportunity: OpportunitySummary;
  selected: boolean;
  onSelect: (id: string) => void;
  onSavedChange?: (id: string, saved: boolean) => void;
};

export function OpportunityListItem({ opportunity, selected, onSelect, onSavedChange }: OpportunityListItemProps) {
  const desktop = useSyncExternalStore(subscribeToDesktop, desktopSnapshot, serverSnapshot);
  const incomingSaved = Boolean(opportunity.saved);
  const [saveState, setSaveState] = useState({ id: opportunity.id, source: incomingSaved, value: incomingSaved });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const savingRef = useRef(false);
  const sourceChanged = saveState.id !== opportunity.id || saveState.source !== incomingSaved;
  if (sourceChanged) setSaveState({ id: opportunity.id, source: incomingSaved, value: incomingSaved });
  const saved = sourceChanged ? incomingSaved : saveState.value;
  const type = opportunity.type.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  const location = [opportunity.location, opportunity.mode].filter((value, index, all) => value && all.indexOf(value) === index).join(" · ");
  const closed = opportunity.expired || (opportunity.status !== undefined && opportunity.status !== "OPEN");
  const hint = !opportunity.owner && !opportunity.applied && !closed
    ? opportunity.reasons?.[0] || (opportunity.match > 0 ? `${opportunity.match}% relevant to your profile` : null)
    : null;

  function select(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.currentTarget.target === "_blank" || !desktopSnapshot()) return;
    event.preventDefault();
    onSelect(opportunity.id);
  }

  async function save() {
    if (savingRef.current || opportunity.owner) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const nextSaved = !saved;
      await apiRequest<unknown>(`/api/opportunities/${encodeURIComponent(opportunity.id)}/save`, { method: saved ? "DELETE" : "POST" });
      setSaveState({ id: opportunity.id, source: incomingSaved, value: nextSaved });
      onSavedChange?.(opportunity.id, nextSaved);
    } catch (requestError: unknown) {
      setError(requestError instanceof NexusApiError ? requestError.message : "Opportunity could not be saved. Try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <article className={`opportunity-card ${styles.row}`} data-selected={selected ? "true" : undefined}>
      <span className={styles.category} title={type} aria-hidden="true"><CategoryIcon type={opportunity.type} /></span>
      <div className={styles.content}>
        <h3 className={styles.title}><Link href={`/opportunities/${encodeURIComponent(opportunity.id)}`} onClick={select} aria-current={desktop && selected ? "true" : undefined}>{opportunity.title}</Link></h3>
        <p className={`opportunity-org ${styles.organization}`}>{opportunity.organization}</p>
        <p className={styles.location}>{location}</p>
        {opportunity.budget ? <p className={styles.budget}>{opportunity.budget}</p> : null}
        <div className={styles.context}>
          {opportunity.owner ? <span className={styles.status}>Your listing</span> : opportunity.applied ? <span className={styles.status}><Check size={13} aria-hidden="true" /> Applied</span> : closed ? <span className={styles.closed}>Applications closed</span> : hint ? <span className={styles.hint}><Sparkles size={13} aria-hidden="true" /><span>{hint}</span></span> : <span>{type}</span>}
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
      </div>
      {!opportunity.owner ? <button type="button" className={styles.save} onClick={save} disabled={saving} aria-label={saving ? "Updating saved opportunity" : saved ? "Unsave opportunity" : "Save opportunity"} aria-pressed={saved}>{saving ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : <Bookmark size={18} fill={saved ? "currentColor" : "none"} aria-hidden="true" />}</button> : null}
    </article>
  );
}
