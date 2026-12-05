"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { ChatMessage } from "./types";
import { useAnchoredMessagePopover } from "./use-anchored-message-popover";
import popoverStyles from "./anchored-message-popover.module.css";
import styles from "./compact-reaction-picker.module.css";

export const messageReactionChoices = [
  { emoji: "👍", label: "Like" },
  { emoji: "❤️", label: "Love" },
  { emoji: "😂", label: "Laugh" },
  { emoji: "🎉", label: "Celebrate" },
  { emoji: "👀", label: "Interested" },
  { emoji: "🙏", label: "Thanks" },
] as const;

/** Nonmodal, anchored palette: keyboard and touch access without covering the chat. */
export function CompactReactionPicker({ id, anchorRef, reactions, busy, error, onClose, onReact }: {
  id: string;
  anchorRef: RefObject<HTMLButtonElement | null>;
  reactions: ChatMessage["reactions"];
  busy: boolean;
  error: string;
  onClose: (restoreFocus: boolean) => void;
  onReact: (emoji: string) => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const { positioned } = useAnchoredMessagePopover({ anchorRef, popupRef, open: true, onClose });

  useEffect(() => {
    if (!positioned || focused.current) return;
    focused.current = true;
    const selected = popupRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    (selected ?? popupRef.current?.querySelector<HTMLButtonElement>("button"))?.focus({ preventScroll: true });
  }, [positioned]);

  return <div id={id} ref={popupRef} popover={typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined} className={`${popoverStyles.popover} ${styles.picker}`} role="dialog" aria-label="React to message" aria-modal="false" aria-busy={busy} tabIndex={-1} onKeyDown={(event) => {
    if (event.key === "Tab") { onClose(true); return; }
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = ["ArrowRight", "ArrowDown"].includes(event.key) ? (index + 1) % buttons.length : ["ArrowLeft", "ArrowUp"].includes(event.key) ? (index - 1 + buttons.length) % buttons.length : event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); buttons[next]?.focus({ preventScroll: true }); }
  }}>
    <div className={styles.choices}>{messageReactionChoices.map(({ emoji, label }) => {
      const selected = reactions?.some((reaction) => reaction.emoji === emoji && reaction.mine) ?? false;
      return <button key={emoji} type="button" className={styles.choice} aria-label={label} aria-pressed={selected} title={`${selected ? "Remove" : "Add"} ${label.toLowerCase()} reaction`} disabled={busy} onClick={() => onReact(emoji)}><span aria-hidden="true">{emoji}</span></button>;
    })}</div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>;
}
