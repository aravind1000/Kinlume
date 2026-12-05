"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { MoreHorizontal } from "lucide-react";
import { useAnchoredMessagePopover } from "./use-anchored-message-popover";
import styles from "./anchored-message-popover.module.css";

export type MessageMenuItem = {
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
} & ({ onSelect: () => void; href?: never } | { href: string; onSelect?: never });

/** Small, keyboard-accessible menu. Only its trigger occupies timeline space. */
export function MessageActionMenu({ label, items, conversation = false, disabled = false, triggerRef }: {
  label: string;
  items: MessageMenuItem[];
  conversation?: boolean;
  disabled?: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);
  const id = useId();

  function close(restoreFocus: boolean) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  function show(last = false) {
    if (disabled) return;
    focusLast.current = last;
    setOpen(true);
  }

  const { positioned } = useAnchoredMessagePopover({ anchorRef: trigger, popupRef: menu, open, onClose: close });

  useEffect(() => {
    if (!open || !positioned) return;
    const enabled = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])');
    if (enabled?.length) enabled[focusLast.current ? enabled.length - 1 : 0]?.focus();
  }, [open, positioned]);

  return <div className={conversation ? "chat-menu" : "message-more"}>
    <button ref={(node) => { trigger.current = node; if (triggerRef) triggerRef.current = node; }} className={conversation ? "chat-menu-trigger" : "message-menu-trigger"} type="button" disabled={disabled} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => open ? close(false) : show()} onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); show(event.key === "ArrowUp"); }
      if (event.key === "Escape" && open) { event.preventDefault(); close(true); }
    }}><MoreHorizontal size={20} aria-hidden="true" /></button>
    {open ? <div id={id} ref={menu} popover="manual" className={`${styles.popover} ${styles.actionMenu} ${conversation ? "chat-more-menu" : "message-more-menu"}`} role="menu" aria-label={label} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
      if (event.key === "Tab") { close(true); return; }
      const enabled = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])')];
      const index = enabled.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "ArrowDown" ? (index + 1) % enabled.length : event.key === "ArrowUp" ? (index - 1 + enabled.length) % enabled.length : event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); enabled[next]?.focus(); }
    }}>{items.map((item) => item.href ? <Link key={item.label} href={item.href} role="menuitem" tabIndex={-1} className={item.danger ? "danger" : undefined} onClick={() => close(false)}>{item.icon}<span>{item.label}</span></Link> : <button key={item.label} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} className={item.danger ? "danger" : undefined} onClick={() => { close(true); item.onSelect?.(); }}>{item.icon}<span>{item.label}</span></button>)}</div> : null}
  </div>;
}
