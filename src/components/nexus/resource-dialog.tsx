"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import styles from "./resource-dialog.module.css";

/** Shared modal behavior for resource creation and editing. */
export function ResourceDialog({ title, description, onClose, busy = false, children }: {
  title: string; description: string; onClose: () => void; busy?: boolean; children: ReactNode;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLElement>(null);
  const state = useRef({ onClose, busy });
  useEffect(() => { state.current = { onClose, busy }; }, [onClose, busy]);
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () => Array.from(dialog.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]') ?? []).filter((element) => !element.hasAttribute("disabled") && element.tabIndex >= 0 && element.getAttribute("type") !== "hidden");
    (dialog.current?.querySelector<HTMLElement>("input, textarea, select") ?? focusable()[0] ?? dialog.current)?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); if (!state.current.busy) state.current.onClose(); }
      if (event.key === "Tab") {
        const elements = focusable();
        const first = elements[0]; const last = elements.at(-1);
        if (!first) { event.preventDefault(); dialog.current?.focus(); return; }
        if (event.shiftKey && (document.activeElement === first || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !dialog.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
      }
    }
    function containFocus(event: FocusEvent) {
      if (!dialog.current?.contains(event.target as Node)) (focusable()[0] ?? dialog.current)?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", containFocus);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", containFocus);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  return createPortal(<div className={`dialog-backdrop resource-dialog-backdrop ${styles.backdrop}`} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section ref={dialog} className={`resource-dialog ${styles.dialog}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} aria-busy={busy} tabIndex={-1}>
      <header><div><h2 id={titleId}>{title}</h2><p id={descriptionId}>{description}</p></div><button type="button" onClick={onClose} disabled={busy} aria-label="Close"><X size={19} /></button></header>
      <div className={styles.body} data-resource-dialog-body>{children}</div>
    </section>
  </div>, document.body);
}
