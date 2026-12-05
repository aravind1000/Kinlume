"use client";

import { useCallback, useEffect, useRef } from "react";
import { apiRequest } from "./api-client";

const TYPING_REFRESH_MS = 5_000;
const TYPING_INACTIVITY_MS = 3_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let pageClientInstanceKey: string | null = null;

function randomClientInstanceKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function clientInstanceKey(): string {
  if (pageClientInstanceKey && uuid.test(pageClientInstanceKey)) return pageClientInstanceKey;
  pageClientInstanceKey = randomClientInstanceKey();
  return pageClientInstanceKey;
}

function canSignal(): boolean {
  return document.visibilityState === "visible" && navigator.onLine !== false;
}

export function useTypingSignal({
  conversationId,
  enabled,
  activity,
}: {
  conversationId: string;
  enabled: boolean;
  activity: string;
}): () => void {
  const queue = useRef<Promise<void>>(Promise.resolve());
  const tabKey = useRef<string | null>(null);
  const activeConversation = useRef<string | null>(null);
  const typing = useRef(false);
  const refreshTimer = useRef<number | undefined>(undefined);
  const inactivityTimer = useRef<number | undefined>(undefined);

  const clearTimers = useCallback(() => {
    if (refreshTimer.current !== undefined) window.clearTimeout(refreshTimer.current);
    if (inactivityTimer.current !== undefined) window.clearTimeout(inactivityTimer.current);
    refreshTimer.current = undefined;
    inactivityTimer.current = undefined;
  }, []);

  const enqueue = useCallback((targetConversationId: string, nextTyping: boolean) => {
    if (!targetConversationId) return Promise.resolve();
    tabKey.current ??= clientInstanceKey();
    const body = JSON.stringify({ typing: nextTyping, clientInstanceKey: tabKey.current });
    queue.current = queue.current
      .catch(() => undefined)
      .then(() => apiRequest<unknown>(`/api/conversations/${encodeURIComponent(targetConversationId)}/typing`, {
        method: "POST",
        body,
      }))
      .then(() => undefined, () => undefined);
    return queue.current;
  }, []);

  const stop = useCallback(() => {
    clearTimers();
    if (!typing.current || !activeConversation.current) return;
    const previousConversation = activeConversation.current;
    typing.current = false;
    activeConversation.current = null;
    enqueue(previousConversation, false);
  }, [clearTimers, enqueue]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current !== undefined) window.clearTimeout(refreshTimer.current);
    const tick = () => {
      if (!typing.current || !activeConversation.current || !canSignal()) {
        stop();
        return;
      }
      void enqueue(activeConversation.current, true).finally(() => {
        if (typing.current) refreshTimer.current = window.setTimeout(tick, TYPING_REFRESH_MS);
      });
    };
    refreshTimer.current = window.setTimeout(tick, TYPING_REFRESH_MS);
  }, [enqueue, stop]);

  useEffect(() => {
    return () => stop();
  }, [conversationId, enabled, stop]);

  useEffect(() => {
    const hasActivity = activity.trim().length > 0;
    if (!enabled || !conversationId || !hasActivity || !canSignal()) {
      stop();
      return;
    }
    if (!typing.current || activeConversation.current !== conversationId) {
      stop();
      activeConversation.current = conversationId;
      typing.current = true;
      enqueue(conversationId, true);
      scheduleRefresh();
    }
    if (inactivityTimer.current !== undefined) window.clearTimeout(inactivityTimer.current);
    inactivityTimer.current = window.setTimeout(stop, TYPING_INACTIVITY_MS);
  }, [activity, conversationId, enabled, enqueue, scheduleRefresh, stop]);

  useEffect(() => {
    const onLifecycle = () => { if (!canSignal()) stop(); };
    window.addEventListener("blur", stop);
    window.addEventListener("offline", stop);
    document.addEventListener("visibilitychange", onLifecycle);
    return () => {
      window.removeEventListener("blur", stop);
      window.removeEventListener("offline", stop);
      document.removeEventListener("visibilitychange", onLifecycle);
    };
  }, [stop]);

  return stop;
}
