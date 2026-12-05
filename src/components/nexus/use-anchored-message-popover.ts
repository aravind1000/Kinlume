"use client";

import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Bounds = { top: number; right: number; bottom: number; left: number };
type Viewport = { top: number; left: number; width: number; height: number };

/** End-aligned and adjacent to its trigger, including a mobile visual viewport. */
export function messagePopoverPlacement(anchor: Bounds, size: { width: number; height: number }, viewport: Viewport) {
  const gutter = 8;
  const gap = 6;
  const width = Math.min(size.width, Math.max(1, viewport.width - gutter * 2));
  const topEdge = viewport.top + gutter;
  const bottomEdge = viewport.top + viewport.height - gutter;
  const below = Math.max(0, bottomEdge - anchor.bottom - gap);
  const above = Math.max(0, anchor.top - gap - topEdge);
  const side = (size.height <= below && below > 0) || below >= above ? "bottom" : "top";
  const maxHeight = Math.max(1, side === "bottom" ? below : above);
  const height = Math.min(size.height, maxHeight);
  const left = Math.max(viewport.left + gutter, Math.min(anchor.right - width, viewport.left + viewport.width - gutter - width));
  const desiredTop = side === "bottom" ? anchor.bottom + gap : anchor.top - gap - height;
  const top = Math.max(topEdge, Math.min(desiredTop, bottomEdge - height));
  return { left, top, width, maxHeight, side };
}

/**
 * Native top-layer positioning, without inline style attributes or a backdrop.
 * Only generated numeric coordinates enter a nonce-authorized stylesheet.
 */
export function useAnchoredMessagePopover({ anchorRef, popupRef, open, onClose }: {
  anchorRef: RefObject<HTMLElement | null>;
  popupRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: (restoreFocus: boolean) => void;
}) {
  const key = `message-popover-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const closeRef = useRef(onClose);
  const [positioned, setPositioned] = useState(false);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const popup = popupRef.current;
    if (!open || !anchor || !popup) return;

    const style = document.createElement("style");
    const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce
      || document.querySelector<HTMLStyleElement>("style[nonce]")?.nonce;
    if (nonce) style.nonce = nonce;
    style.dataset.messagePopoverStyle = key;
    popup.dataset.popoverKey = key;
    document.head.append(style);

    if (typeof popup.showPopover === "function") {
      try { popup.showPopover(); } catch { /* Fixed placement remains usable without a top layer. */ }
    } else popup.removeAttribute("popover");

    function place() {
      if (!anchor || !popup) return;
      const visual = window.visualViewport;
      const viewport = { top: visual?.offsetTop ?? 0, left: visual?.offsetLeft ?? 0, width: visual?.width ?? window.innerWidth, height: visual?.height ?? window.innerHeight };
      // Reset only our own rule to measure the CSS-defined preferred dimensions.
      style.textContent = `[data-popover-key="${key}"]{max-width:${Math.max(1, viewport.width - 16)}px!important;max-height:none!important;}`;
      const rect = popup.getBoundingClientRect();
      const placement = messagePopoverPlacement(anchor.getBoundingClientRect(), { width: rect.width, height: rect.height }, viewport);
      style.textContent = `[data-popover-key="${key}"]{left:${placement.left}px!important;top:${placement.top}px!important;right:auto!important;bottom:auto!important;width:${placement.width}px!important;max-width:${Math.max(1, viewport.width - 16)}px!important;max-height:${placement.maxHeight}px!important;}`;
      popup.dataset.side = placement.side;
      popup.dataset.popoverPositioned = "true";
      setPositioned(true);
    }

    function outside(event: Event) {
      if (event.target instanceof Node && !popup?.contains(event.target) && !anchor?.contains(event.target)) closeRef.current(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current(true);
    }
    function scroll(event: Event) {
      // Long menus may scroll independently on landscape phones / open keyboards.
      if (event.target instanceof Node && popup?.contains(event.target)) return;
      closeRef.current(false);
    }

    place();
    let resizeFrame = 0;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(place);
    }) : null;
    observer?.observe(popup);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", scroll);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(resizeFrame);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", scroll);
      if (typeof popup.hidePopover === "function") {
        try { popup.hidePopover(); } catch { /* It may already be disconnected. */ }
      }
      delete popup.dataset.popoverPositioned;
      delete popup.dataset.popoverKey;
      style.remove();
    };
  }, [anchorRef, key, open, popupRef]);

  return { positioned: open && positioned };
}
