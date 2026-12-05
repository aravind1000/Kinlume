"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ChatMessage } from "./types";

function afterBoundary(message: ChatMessage, boundary: ChatMessage) {
  return message.createdAt > boundary.createdAt || (message.createdAt === boundary.createdAt && message.id > boundary.id);
}

/** Tracks actual received message IDs, not unread counts, receipt updates, or older pages. */
export function useMessageScroll({ streamRef, messages, scope, enabled, searchActive }: {
  streamRef: RefObject<HTMLDivElement | null>;
  messages: ChatMessage[];
  scope: string;
  enabled: boolean;
  searchActive: boolean;
}) {
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [newMessageCount, setNewMessageCount] = useState(0);
  const tracking = useRef<{ scope: string; boundary: ChatMessage | undefined; known: Set<string>; pending: Set<string> }>({ scope: "", boundary: undefined, known: new Set(), pending: new Set() });

  const measure = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const away = stream.scrollHeight - stream.scrollTop - stream.clientHeight > 80;
    setAwayFromLatest(away);
    if (!away) { tracking.current.pending.clear(); setNewMessageCount(0); }
  }, [streamRef]);

  useLayoutEffect(() => {
    const state = tracking.current;
    const latest = messages.at(-1);
    if (state.scope !== scope) {
      tracking.current = { scope, boundary: latest, known: new Set(messages.map((message) => message.id)), pending: new Set() };
    } else {
      const loaded = new Set(messages.map((message) => message.id));
      state.pending = new Set([...state.pending].filter((id) => loaded.has(id)));
      for (const message of messages) {
        if (!searchActive && state.boundary && !state.known.has(message.id) && !message.mine && !["SYSTEM", "INTRODUCTION"].includes(message.type) && afterBoundary(message, state.boundary)) state.pending.add(message.id);
        state.known.add(message.id);
      }
      if (latest && (!state.boundary || afterBoundary(latest, state.boundary))) state.boundary = latest;
    }
    // These values describe the browser's post-render scroll position, not a
    // second source of truth for messages. No arriving message moves the page.
    const synchronize = () => { measure(); setNewMessageCount(tracking.current.pending.size); };
    synchronize();
  }, [messages, scope, searchActive, measure]);

  useEffect(() => {
    if (!enabled) return;
    const stream = streamRef.current;
    if (!stream) return;
    stream.addEventListener("scroll", measure, { passive: true });
    stream.addEventListener("load", measure, true);
    stream.addEventListener("loadedmetadata", measure, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(stream);
    measure();
    return () => {
      stream.removeEventListener("scroll", measure);
      stream.removeEventListener("load", measure, true);
      stream.removeEventListener("loadedmetadata", measure, true);
      observer?.disconnect();
    };
  }, [enabled, scope, measure, streamRef]);

  const jumpToLatest = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    tracking.current.pending.clear(); setNewMessageCount(0);
    // A single immediate viewport move remains usable with reduced motion and
    // does not animate past or falsely mark intermediate messages as read.
    stream.scrollTop = stream.scrollHeight;
    measure();
    stream.focus({ preventScroll: true });
  }, [measure, streamRef]);

  return { awayFromLatest, newMessageCount, jumpToLatest };
}
