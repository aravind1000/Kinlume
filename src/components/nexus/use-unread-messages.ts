"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "./api-client";
import { NEXION_MESSAGES_CHANGED_EVENT } from "./notification-events";

export function useUnreadMessages(viewerId: string | null) {
  const [state, setState] = useState<{ viewerId: string; count: number } | null>(null);
  useEffect(() => {
    if (!viewerId) return;
    const currentUserId = viewerId;
    let stopped = false;
    let pending = false;
    let queued = false;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    const clearTimer = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    const available = () => document.visibilityState === "visible" && navigator.onLine !== false;
    function refresh() {
      clearTimer();
      if (stopped || !available()) return;
      if (pending) { queued = true; return; }
      pending = true;
      queued = false;
      controller = new AbortController();
      void apiRequest<unknown>("/api/conversations/unread-count", { signal: controller.signal }).then((payload) => {
        if (stopped || !payload || typeof payload !== "object") return;
        const count = (payload as Record<string, unknown>).unreadConversationCount;
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) setState({ viewerId: currentUserId, count });
      }).catch(() => { /* Keep the last confirmed count; never replace an unavailable read with zero. */ }).finally(() => {
        pending = false;
        controller = undefined;
        if (stopped || !available()) return;
        if (queued) refresh();
        else timer = window.setTimeout(refresh, 30_000);
      });
    }
    window.addEventListener(NEXION_MESSAGES_CHANGED_EVENT, refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      window.removeEventListener(NEXION_MESSAGES_CHANGED_EVENT, refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [viewerId]);
  return state?.viewerId === viewerId ? state.count : null;
}
