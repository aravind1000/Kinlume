"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { apiRequest } from "./api-client";
import type { ChatMessage } from "./types";

const incoming = (message: ChatMessage) => !message.mine && !["SYSTEM", "INTRODUCTION"].includes(message.type);

/** Loading inbox metadata is not delivery. Call only with fetched message payloads. */
export function useDeliveredMessages() {
  const acknowledged = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  return useCallback((conversationId: string, messages: readonly ChatMessage[]) => {
    const ids = messages.filter(incoming).map(({ id }) => id).filter((id) => !acknowledged.current.has(`${conversationId}:${id}`) && !pending.current.has(`${conversationId}:${id}`));
    for (let offset = 0; offset < ids.length; offset += 100) {
      const messageIds = ids.slice(offset, offset + 100);
      for (const id of messageIds) pending.current.add(`${conversationId}:${id}`);
      void apiRequest(`/api/conversations/${encodeURIComponent(conversationId)}/delivered`, { method: "POST", body: JSON.stringify({ messageIds }) })
        .then(() => { for (const id of messageIds) acknowledged.current.add(`${conversationId}:${id}`); })
        .catch(() => undefined) // A later successful fetch retries; history remains usable offline.
        .finally(() => { for (const id of messageIds) pending.current.delete(`${conversationId}:${id}`); });
    }
  }, []);
}

/** Read receipts require a visible incoming message, not merely an open thread. */
export function useVisibleMessageReads({ conversationId, messages, visible, streamRef, onRead }: {
  conversationId: string;
  messages: readonly ChatMessage[];
  visible: boolean;
  streamRef: RefObject<HTMLDivElement | null>;
  onRead: (id: string, messageIds: string[]) => Promise<unknown>;
}) {
  const acknowledged = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  useEffect(() => {
    const stream = streamRef.current;
    if (!conversationId || !visible || !stream) return;
    const eligible = new Set(messages.filter(incoming).map(({ id }) => id));
    let stopped = false;
    const inspect = () => {
      if (stopped || document.visibilityState === "hidden") return;
      const bounds = stream.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const messageIds = [...stream.querySelectorAll<HTMLElement>("[data-message-id]")].flatMap((node) => {
        const id = node.dataset.messageId;
        if (!id || !eligible.has(id) || acknowledged.current.has(`${conversationId}:${id}`) || pending.current.has(`${conversationId}:${id}`)) return [];
        const rect = node.getBoundingClientRect();
        // At least half of a short message, or 80px of a long one, must be visible.
        const visibleHeight = Math.min(rect.bottom, bounds.bottom, window.innerHeight) - Math.max(rect.top, bounds.top, 0);
        return rect.width > 0 && rect.height > 0 && visibleHeight >= Math.min(rect.height / 2, 80)
          && rect.right > Math.max(bounds.left, 0) && rect.left < Math.min(bounds.right, window.innerWidth) ? [id] : [];
      });
      for (let offset = 0; offset < messageIds.length; offset += 100) {
        const ids = messageIds.slice(offset, offset + 100);
        for (const id of ids) pending.current.add(`${conversationId}:${id}`);
        void onRead(conversationId, ids).then(() => { for (const id of ids) acknowledged.current.add(`${conversationId}:${id}`); })
          .catch(() => undefined).finally(() => { for (const id of ids) pending.current.delete(`${conversationId}:${id}`); });
      }
    };
    const observer = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(inspect, { root: stream, threshold: [0, 0.5, 1] }) : null;
    stream.querySelectorAll("[data-message-id]").forEach((node) => observer?.observe(node));
    const timer = window.setTimeout(inspect, 0);
    stream.addEventListener("scroll", inspect, { passive: true });
    window.addEventListener("resize", inspect);
    document.addEventListener("visibilitychange", inspect);
    return () => { stopped = true; window.clearTimeout(timer); observer?.disconnect(); stream.removeEventListener("scroll", inspect); window.removeEventListener("resize", inspect); document.removeEventListener("visibilitychange", inspect); };
  }, [conversationId, messages, onRead, streamRef, visible]);
}
