"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { MoreHorizontal } from "lucide-react";
import type { SignalPost, SignalKind } from "@/domain/feed";
import { Avatar } from "./ui";
import { NexusApiError } from "./api-client";
import { useAnchoredMessagePopover } from "./use-anchored-message-popover";
import styles from "./feed.module.css";

export const signalLabels: Record<SignalKind, { label: string; prompt: string; hint: string }> = {
  UPDATE: { label: "Update", prompt: "What's on your mind?", hint: "An observation, an experience, or a little context about your world." },
  BUILDING: { label: "Building", prompt: "What are you bringing to life?", hint: "Share progress, an experiment, or the next problem you're working on." },
  QUESTION: { label: "Question", prompt: "What would you like to understand?", hint: "A specific question helps the right person find you." },
  OFFER: { label: "Can offer", prompt: "What can you help someone with?", hint: "Share your time, knowledge, feedback, or an introduction." },
  LOOKING_FOR: { label: "Looking for", prompt: "What would move you forward?", hint: "Tell people what you need and what a useful next step looks like." },
  MILESTONE: { label: "Milestone", prompt: "What did you learn or accomplish?", hint: "Celebrate the progress, and share something others can learn from it." },
};

export function feedError(error: unknown, fallback = "That change could not be confirmed. Please try again.") {
  return error instanceof NexusApiError ? error.message : fallback;
}
export function feedDenied(error: unknown) { return error instanceof NexusApiError && [401, 403, 404].includes(error.status); }
export function memberName(author: SignalPost["author"]) {
  return [author.profile?.firstName, author.profile?.lastName].filter(Boolean).join(" ").trim() || "Kinlume member";
}
export function FeedAvatar({ author, small = false }: { author: SignalPost["author"]; small?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const name = memberName(author);
  const url = author.profile?.avatarUrl;
  return <Avatar name={name} initials={name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("")} size={small ? "sm" : "md"} src={url && failed !== url ? url : undefined} onPhotoError={() => setFailed(url ?? null)} />;
}
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });
export function FeedDate({ value, editedAt }: { value: string; editedAt?: string | null }) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()} title={`${dateFormat.format(date)} UTC`}>{dateFormat.format(date)}{editedAt ? " · edited" : ""}</time> : <span>Date unavailable</span>;
}
export function FeedAuthor({ author, children }: { author: SignalPost["author"]; children?: ReactNode }) {
  return <div className={styles.author}><FeedAvatar author={author} /><div><Link href={`/profile/${encodeURIComponent(author.id)}`}>{memberName(author)}</Link>{author.profile?.headline ? <p>{author.profile.headline}</p> : null}{children}</div></div>;
}
export function FeedText({ body, compact = false }: { body: string; compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const long = body.length > (compact ? 280 : 550) || body.split("\n").length > 7;
  return <div className={styles.text}><p className={long && !expanded ? styles.clamped : undefined}>{body}</p>{long ? <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Read more"}</button> : null}</div>;
}
export function FeedLink({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  let link: URL;
  try { link = new URL(value); if (!["http:", "https:"].includes(link.protocol) || link.username || link.password) return null; } catch { return null; }
  return <a className={styles.linkPreview} href={link.href} target="_blank" rel="noopener noreferrer"><span>SHARED LINK</span><strong>{link.hostname.replace(/^www\./, "")}</strong><small>{link.pathname === "/" ? "Open shared resource ↗" : `${link.pathname} ↗`}</small></a>;
}

/** Non-modal, keyboard-accessible actions anchored to their actual trigger. */
export function FeedMenu({ children, label = "Post actions", trigger }: { children: (close: () => void) => ReactNode; label?: string; trigger?: ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [restoreFocus, setRestoreFocus] = useState(true);
  const wasOpen = useRef(false);
  function close(restore = true) { setRestoreFocus(restore); setOpen(false); }
  useEffect(() => { if (wasOpen.current && !open && restoreFocus) anchor.current?.focus({ preventScroll: true }); wasOpen.current = open; }, [open, restoreFocus]);
  const { positioned } = useAnchoredMessagePopover({ anchorRef: anchor, popupRef: popup, open, onClose: close });
  useEffect(() => { if (open && positioned) popup.current?.querySelector<HTMLElement>("button:not(:disabled),a[href]")?.focus({ preventScroll: true }); }, [open, positioned]);
  return <><button ref={anchor} className={trigger ? styles.shareTrigger : styles.menuTrigger} type="button" aria-label={label} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}>{trigger ?? <MoreHorizontal size={20} aria-hidden="true" />}</button>{open ? createPortal(<div ref={popup} popover="manual" className={styles.menu} role="menu" aria-label={label} onKeyDown={(event) => {
    const items = Array.from(popup.current?.querySelectorAll<HTMLElement>("button:not(:disabled),a[href]") ?? []);
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) { event.preventDefault(); const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length; items[index]?.focus(); }
    if (event.key === "Tab") close(false);
  }}>{children(() => close())}</div>, document.body) : null}</>;
}
