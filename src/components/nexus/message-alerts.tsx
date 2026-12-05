"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MessageCircle, Volume2, VolumeX, X } from "lucide-react";
import { apiRequest } from "./api-client";
import { adaptConversationMessages } from "./data-adapters";
import { useDeliveredMessages } from "./use-message-receipts";
import type { ChatMessage } from "./types";
import { useEngagementInvalidation, useEngagementStream } from "./use-engagement-stream";
import { enableMessageAudio, MESSAGE_SOUND_CHANGED, messageSoundEnabled, playMessageSound, setMessageSound } from "./message-sound";
import styles from "./message-alerts.module.css";

function object(value: unknown): Record<string, unknown> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
type LastMessage = { conversationId: string; messageId: string; createdAt: number; eligible: boolean; deliveredMessage: ChatMessage | null };
export function alertMessageSnapshot(payload: unknown, userId: string): LastMessage[] | null {
  const root = object(payload);
  if (!root || !Array.isArray(root.conversations)) return null;
  return root.conversations.flatMap((item) => {
    const conversation = object(item); const message = object(conversation?.lastMessage); const inbox = object(conversation?.inbox);
    if (!conversation || typeof conversation.id !== "string" || !message || typeof message.id !== "string" || typeof message.createdAt !== "string" || !Number.isFinite(Date.parse(message.createdAt))) return [];
    const incoming = typeof message.mine === "boolean" ? !message.mine : typeof message.senderId === "string" && message.senderId !== userId;
    const anonymous = conversation.kind === "ANONYMOUS";
    // Some inbox endpoints may return only metadata. A delivery acknowledgment
    // requires the complete authorized payload, including its attachment list.
    const fullPayload = incoming && ["DIRECT", "GROUP", "ANONYMOUS"].includes(String(conversation.kind))
      && conversation.status !== "ENDED" && (!anonymous || typeof conversation.identityRevealedAt === "string")
      && message.conversationId === conversation.id && typeof message.type === "string"
      && (typeof message.body === "string" || typeof message.sanitizedBody === "string") && Array.isArray(message.attachments);
    const deliveredMessage = fullPayload ? adaptConversationMessages({ messages: [message] }, userId, anonymous, conversation.id)[0] ?? null : null;
    return [{ conversationId: conversation.id, messageId: message.id, createdAt: Date.parse(message.createdAt), eligible: incoming && conversation.unread === true && conversation.muted !== true && inbox?.archived !== true && conversation.status !== "ENDED" && !["SYSTEM", "INTRODUCTION"].includes(String(message.type)), deliveredMessage }];
  });
}

export function MessageSoundPreference({ userId }: { userId: string }) {
  const [enabled, setEnabled] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const sync = () => setEnabled(messageSoundEnabled(userId));
    const timer = window.setTimeout(sync, 0);
    window.addEventListener("storage", sync); window.addEventListener(MESSAGE_SOUND_CHANGED, sync);
    return () => { window.clearTimeout(timer); window.removeEventListener("storage", sync); window.removeEventListener(MESSAGE_SOUND_CHANGED, sync); };
  }, [userId]);
  async function toggle() {
    const next = !enabled;
    const available = next ? await enableMessageAudio() : true;
    setMessageSound(userId, next); setEnabled(next);
    setNotice(next ? available ? "Message sound is enabled in this browser." : "Sound preference saved. Your browser may require another interaction before playback." : "Message sound is off.");
  }
  return <div className={styles.soundPreference}><div><strong>Message sound</strong><p>Optional soft sound for new messages in this browser. After reloading, activate sound here if your browser blocks it.</p>{notice ? <small role="status">{notice}</small> : null}</div><button type="button" aria-pressed={enabled} onClick={() => void toggle()}>{enabled ? <Volume2 size={16} /> : <VolumeX size={16} />}{enabled ? "Sound on" : "Sound off"}</button></div>;
}

/** Full inbox payloads grant delivery, never read receipts or media downloads. */
export function MessageAlerts() {
  const acknowledgeDelivery = useDeliveredMessages();
  const pathname = usePathname();
  const { fallbackActive } = useEngagementStream();
  const [revision, setRevision] = useState(0);
  const [toast, setToast] = useState<{ conversationId: string; messageId: string } | null>(null);
  const baseline = useRef(false);
  const seen = useRef(new Set<string>());
  const latest = useRef(new Map<string, number>());
  const user = useRef("");
  const started = useRef<number | null>(null);
  const lastSound = useRef(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEngagementInvalidation(["conversation.changed", "reset", "resource.revoked"], refresh);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      async function load() {
        try {
          started.current ??= Date.now();
          if (!user.current) {
            const payload = await apiRequest<unknown>("/api/me", { signal: controller.signal });
            const me = object(object(payload)?.user);
            if (!me || typeof me.id !== "string") return;
            user.current = me.id;
          }
          const payload = await apiRequest<unknown>("/api/conversations", { signal: controller.signal });
          if (!active) return;
          const messages = alertMessageSnapshot(payload, user.current);
          if (!messages) return;
          let next: LastMessage | null = null;
          for (const message of messages) {
            if (message.deliveredMessage) acknowledgeDelivery(message.conversationId, [message.deliveredMessage]);
            const key = `${message.conversationId}:${message.messageId}`;
            const newer = message.createdAt >= (latest.current.get(message.conversationId) ?? started.current!);
            if (baseline.current && !seen.current.has(key) && newer && message.eligible) next = message;
            seen.current.add(key);
            latest.current.set(message.conversationId, Math.max(message.createdAt, latest.current.get(message.conversationId) ?? 0));
          }
          baseline.current = true;
          if (next && document.visibilityState !== "hidden" && pathname !== "/messages") {
            setToast({ conversationId: next.conversationId, messageId: next.messageId });
            if (messageSoundEnabled(user.current) && Date.now() - lastSound.current > 2000) { playMessageSound(); lastSound.current = Date.now(); }
          }
        } catch { /* Message delivery is independent of optional alerts. */ }
      }
      void load();
    }, 200);
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [acknowledgeDelivery, pathname, revision]);
  useEffect(() => {
    const interval = fallbackActive ? window.setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, 30_000) : null;
    const resume = () => { if (document.visibilityState !== "hidden") refresh(); };
    window.addEventListener("focus", resume); document.addEventListener("visibilitychange", resume);
    return () => { if (interval !== null) window.clearInterval(interval); window.removeEventListener("focus", resume); document.removeEventListener("visibilitychange", resume); };
  }, [fallbackActive, refresh]);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), 10_000); return () => window.clearTimeout(timer); }, [toast]);
  if (!toast || pathname === "/messages") return null;
  return <aside className={styles.toast} aria-label="New message notification"><MessageCircle size={21} aria-hidden="true" /><div><p role="status">You have a new message.</p><Link href={`/messages?conversation=${encodeURIComponent(toast.conversationId)}`} onClick={() => setToast(null)}>Open conversation</Link><Link className={styles.preferencesLink} href="/settings?tab=communication#communication">Sound settings</Link></div><button type="button" aria-label="Dismiss message notification" onClick={() => setToast(null)}><X size={17} /></button></aside>;
}
