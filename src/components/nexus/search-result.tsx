"use client";

import { useState } from "react";
import Link from "next/link";
import { BriefcaseBusiness, CalendarDays, ChevronRight, FolderKanban, UsersRound } from "lucide-react";
import { ResourceDialog } from "./resource-dialog";
import { Avatar, Tag } from "./ui";
import styles from "./search-result.module.css";

export function SearchResult({ group, item }: { group: string; item: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const name = typeof item.name === "string" ? item.name : typeof item.title === "string" ? item.title : "Untitled result";
  const description = typeof item.headline === "string" && item.headline.trim() ? item.headline : typeof item.description === "string" ? item.description : "";
  const routes: Record<string, string> = { people: "/profile", circles: "/circles", opportunities: "/opportunities", events: "/events" };
  const route = routes[group];
  const href = route && typeof item.id === "string" ? `${route}/${encodeURIComponent(item.id)}` : null;
  const Icon = group === "circles" ? UsersRound : group === "events" ? CalendarDays : group === "projects" ? FolderKanban : BriefcaseBusiness;
  const avatarUrl = typeof item.avatarUrl === "string" && /^(?:\/(?!\/)|https:\/\/)/i.test(item.avatarUrl) && !/[\\\u0000-\u0020]/.test(item.avatarUrl) ? item.avatarUrl : undefined;
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
  const metadata: string[] = [];
  if (group === "people" && Array.isArray(item.skills)) {
    const skills = item.skills.filter((skill): skill is string => typeof skill === "string" && Boolean(skill.trim())).slice(0, 3);
    if (skills.length) metadata.push(skills.join(" · "));
  }
  if (group === "circles") {
    if (typeof item.category === "string" && item.category.trim()) metadata.push(item.category);
    if (typeof item.memberCount === "number" && Number.isSafeInteger(item.memberCount) && item.memberCount >= 0) metadata.push(`${item.memberCount.toLocaleString("en")} member${item.memberCount === 1 ? "" : "s"}`);
  }
  if (group === "opportunities") {
    if (typeof item.type === "string") metadata.push(item.type.replaceAll("_", " ").toLowerCase());
    if (item.remote === true) metadata.push("Remote");
    else if (typeof item.location === "string" && item.location.trim()) metadata.push(item.location);
  }
  if (group === "events") {
    const start = typeof item.startsAt === "string" ? new Date(item.startsAt) : null;
    if (start && Number.isFinite(start.getTime())) metadata.push(start.toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" }));
    if (item.mode === "ONLINE") metadata.push("Online");
    else if (typeof item.location === "string" && item.location.trim()) metadata.push(item.location);
  }
  if (group === "projects" && typeof item.status === "string") metadata.push(item.status.replaceAll("_", " ").toLowerCase());
  const content = <>
    {group === "people" ? <span className={styles.avatar}><Avatar initials={initials} name={name} src={failedAvatar === avatarUrl ? undefined : avatarUrl} onPhotoError={() => setFailedAvatar(avatarUrl)} size="sm" accent="blue" /></span> : <span className={styles.icon}><Icon size={21} aria-hidden="true" /></span>}
    <span className={styles.copy}><strong>{name}</strong>{description ? <span className={styles.description}>{description}</span> : null}{metadata.length ? <span className={styles.meta}>{metadata.join(" · ")}</span> : null}</span>
    <ChevronRight size={16} className={styles.chevron} aria-hidden="true" />
  </>;
  if (href) return <Link href={href} className={styles.result}>{content}</Link>;
  return <>
    <button type="button" className={styles.result} onClick={() => setOpen(true)} aria-label={`View ${name}`}>{content}</button>
    {open ? <ResourceDialog title={name} description="Public project details from the network." onClose={() => setOpen(false)}>
      <div className={styles.details}>
        {typeof item.status === "string" ? <Tag>{item.status.replaceAll("_", " ").toLowerCase()}</Tag> : null}
        <p>{typeof item.description === "string" && item.description.trim() ? item.description : "No project description has been shared."}</p>
      </div>
    </ResourceDialog> : null}
  </>;
}
