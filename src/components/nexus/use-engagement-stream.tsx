"use client";

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiRequest, NexusApiError } from "./api-client";
import {
  EngagementStreamContext,
  engagementInvalidationTypes,
  type EngagementInvalidation,
  type EngagementInvalidationType,
  type EngagementListener,
  type EngagementStreamStatus,
  type EngagementStreamValue,
} from "./engagement-stream-context";
import { dispatchMessagesChanged, dispatchNotificationsChanged } from "./notification-events";
import { createSseParser, type SseFrame } from "./sse-parser";

const CURSOR_KEY_PREFIX = "nexion:engagement-stream:v1:";
const CURRENT_USER_KEY = "nexion:engagement-stream:current-user";
const STREAM_PATH = "/api/events/stream";
const PRESENCE_INTERVAL_MS = 30_000;
const PRESENCE_KEY_PREFIX = "nexion:presence:next-heartbeat:v1:";
const FAILURE_THRESHOLD = 3;
const MIN_RETRY_MS = 250;
const MAX_RETRY_MS = 30_000;
const durableTypes = new Set<EngagementInvalidationType>(engagementInvalidationTypes.filter((type) => type !== "reset"));
const safeIdentifier = /^[A-Za-z0-9_-]{1,191}$/;

type ParsedFrame =
  | Readonly<{ kind: "close" | "cursor" }>
  | Readonly<{ kind: "reset"; event: EngagementInvalidation }>
  | Readonly<{ kind: "invalidation"; event: EngagementInvalidation }>
  | Readonly<{ kind: "typing"; label?: string; typing: boolean }>;

function storageGet(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}

function storageSet(key: string, value: string): void {
  try { window.sessionStorage.setItem(key, value); } catch { /* Streaming remains usable when storage is unavailable. */ }
}

function storageRemove(key: string): void {
  try { window.sessionStorage.removeItem(key); } catch { /* Nothing else to clear. */ }
}

function jsonObject(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid engagement event data");
  return parsed as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}

function parseFrame(frame: SseFrame): ParsedFrame {
  const data = jsonObject(frame.data);
  if (frame.event === "typing.changed") {
    if (frame.id !== undefined || typeof data.typing !== "boolean") throw new Error("Invalid typing event");
    const keys = data.label === undefined ? ["typing"] : ["label", "typing"];
    if (!exactKeys(data, keys) || (data.label !== undefined && (typeof data.label !== "string" || data.label.length < 1 || data.label.length > 120))) {
      throw new Error("Invalid typing event");
    }
    if (data.typing && typeof data.label !== "string") throw new Error("Invalid typing event");
    return { kind: "typing", ...(typeof data.label === "string" ? { label: data.label } : {}), typing: data.typing };
  }

  if (!frame.id) throw new Error("Durable engagement events require an opaque cursor");
  if (frame.event === "cursor" || frame.event === "close") {
    if (!exactKeys(data, [])) throw new Error("Invalid engagement control event");
    return { kind: frame.event };
  }
  if (frame.event === "reset") {
    if (!exactKeys(data, ["reason"]) || !["INITIAL", "RETENTION"].includes(String(data.reason))) {
      throw new Error("Invalid stream reset");
    }
    return { kind: "reset", event: { type: "reset" } };
  }
  if (!engagementInvalidationTypes.includes(frame.event as EngagementInvalidationType)
    || !durableTypes.has(frame.event as EngagementInvalidationType)
    || !exactKeys(data, ["id"])
    || typeof data.id !== "string"
    || !safeIdentifier.test(data.id)) {
    throw new Error("Unknown engagement invalidation");
  }
  return {
    kind: "invalidation",
    event: { type: frame.event as EngagementInvalidationType, id: data.id },
  };
}

function isVisibleAndOnline(): boolean {
  return document.visibilityState === "visible" && navigator.onLine !== false;
}

function boundedRetryAfter(value: string | null): number | null {
  if (!value || !/^\d{1,3}$/u.test(value)) return null;
  const milliseconds = Number(value) * 1_000;
  return milliseconds >= 1_000 && milliseconds <= 60_000 ? milliseconds : null;
}

function cursorKey(userId: string): string {
  return `${CURSOR_KEY_PREFIX}${userId}`;
}

export function clearEngagementStreamSession(): void {
  const currentUser = storageGet(CURRENT_USER_KEY);
  if (currentUser) storageRemove(cursorKey(currentUser));
  storageRemove(CURRENT_USER_KEY);
}

export function EngagementStreamProvider({
  userId,
  children,
  onUnauthorized,
}: {
  userId: string | null;
  children: ReactNode;
  onUnauthorized?: () => void;
}) {
  const [status, setStatus] = useState<EngagementStreamStatus>(userId ? "connecting" : "idle");
  const [fallbackActive, setFallbackActive] = useState(false);
  const [conversationScope, setConversationScopeState] = useState<string | null>(null);
  const [typingIndicators, setTypingIndicators] = useState<readonly string[]>([]);
  const [onlineUserIds, setOnlineUserIds] = useState<ReadonlySet<string>>(() => new Set());
  const listeners = useRef(new Map<EngagementInvalidationType, Set<EngagementListener>>());

  const subscribe = useCallback((type: EngagementInvalidationType, listener: EngagementListener) => {
    const current = listeners.current.get(type) ?? new Set<EngagementListener>();
    current.add(listener);
    listeners.current.set(type, current);
    return () => {
      const active = listeners.current.get(type);
      active?.delete(listener);
      if (active?.size === 0) listeners.current.delete(type);
    };
  }, []);

  const dispatch = useCallback((event: EngagementInvalidation) => {
    for (const listener of listeners.current.get(event.type) ?? []) listener(event);
    if (event.type === "notifications.changed" || event.type === "reset") dispatchNotificationsChanged();
    if (event.type === "conversation.changed" || event.type === "connections.changed" || event.type === "resource.revoked" || event.type === "reset") dispatchMessagesChanged();
  }, []);

  const setConversationScope = useCallback((conversationId: string | null) => {
    setConversationScopeState((current) => current === conversationId ? current : conversationId);
    setTypingIndicators([]);
  }, []);

  const refreshPresence = useCallback(async (requestedIds: readonly string[]) => {
    if (!isVisibleAndOnline()) return;
    const ids = [...new Set(requestedIds)].filter((id) => safeIdentifier.test(id)).slice(0, 50);
    if (ids.length === 0) return;
    const query = new URLSearchParams();
    for (const id of ids) query.append("userId", id);
    const payload = await apiRequest<unknown>(`/api/presence?${query.toString()}`);
    if (!payload || typeof payload !== "object" || !Array.isArray((payload as { onlineUserIds?: unknown }).onlineUserIds)) return;
    const allowed = new Set(ids);
    const online = (payload as { onlineUserIds: unknown[] }).onlineUserIds
      .filter((id): id is string => typeof id === "string" && allowed.has(id));
    setOnlineUserIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      for (const id of online) next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!userId) {
      const reset = window.setTimeout(() => {
        setStatus("idle");
        setFallbackActive(false);
        setTypingIndicators([]);
        setOnlineUserIds(new Set());
      }, 0);
      return () => window.clearTimeout(reset);
    }
    const streamUserId = userId;
    const previousUser = storageGet(CURRENT_USER_KEY);
    if (previousUser && previousUser !== streamUserId) storageRemove(cursorKey(previousUser));
    storageSet(CURRENT_USER_KEY, streamUserId);

    let stopped = false;
    let controller: AbortController | null = null;
    let timer: number | undefined;
    let failureCount = 0;
    let retryDelay = 1_000;

    const clearTimer = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const schedule = (delayMs: number) => {
      clearTimer();
      if (!stopped && isVisibleAndOnline()) timer = window.setTimeout(() => { void connect(); }, delayMs);
    };
    const markHealthy = () => {
      failureCount = 0;
      retryDelay = 1_000;
      setFallbackActive(false);
      setStatus("live");
    };
    const recordFailure = (requestedDelay?: number) => {
      if (!isVisibleAndOnline() || stopped) {
        setStatus("paused");
        return;
      }
      failureCount += 1;
      if (failureCount >= FAILURE_THRESHOLD) {
        setFallbackActive(true);
        setStatus("fallback");
      } else setStatus("connecting");
      const delay = requestedDelay ?? Math.min(MAX_RETRY_MS, retryDelay + Math.floor(Math.random() * 250));
      retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
      schedule(delay);
    };

    async function connect(): Promise<void> {
      if (stopped || controller || !isVisibleAndOnline()) {
        if (!stopped && !isVisibleAndOnline()) setStatus("paused");
        return;
      }
      clearTimer();
      setStatus((current) => current === "fallback" ? current : "connecting");
      controller = new AbortController();
      const currentController = controller;
      let expectedClose = false;
      let retryFromServer: number | undefined;
      try {
        const headers = new Headers({ Accept: "text/event-stream" });
        const cursor = storageGet(cursorKey(streamUserId));
        if (cursor) headers.set("Last-Event-ID", cursor);
        const query = conversationScope ? `?conversation=${encodeURIComponent(conversationScope)}` : "";
        const response = await fetch(`${STREAM_PATH}${query}`, {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers,
          signal: currentController.signal,
        });
        if (response.status === 400) {
          storageRemove(cursorKey(streamUserId));
          controller = null;
          schedule(0);
          return;
        }
        if (response.status === 401) {
          stopped = true;
          clearEngagementStreamSession();
          setStatus("signed-out");
          setFallbackActive(false);
          onUnauthorized?.();
          return;
        }
        if (response.status === 429) {
          retryFromServer = boundedRetryAfter(response.headers.get("Retry-After")) ?? 5_000;
          throw new Error("Engagement stream rate limited");
        }
        if (!response.ok || !response.body || !response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream")) {
          throw new Error("Invalid engagement stream response");
        }

        const parser = createSseParser({
          onRetry: (milliseconds) => { retryFromServer = milliseconds; },
          onEvent: (frame) => {
            const parsed = parseFrame(frame);
            if (frame.id) storageSet(cursorKey(streamUserId), frame.id);
            if (parsed.kind === "typing") {
              setTypingIndicators((current) => {
                if (!parsed.typing) return parsed.label ? current.filter((label) => label !== parsed.label) : [];
                if (!parsed.label || current.includes(parsed.label)) return current;
                return [...current, parsed.label].sort();
              });
            } else if (parsed.kind === "invalidation" || parsed.kind === "reset") {
              dispatch(parsed.event);
            }
            if (parsed.kind === "close") expectedClose = true;
            markHealthy();
          },
        });
        const reader = response.body.getReader();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          parser.push(chunk.value);
        }
        parser.finish();
        if (!expectedClose) throw new Error("Engagement stream ended unexpectedly");
        controller = null;
        if (!stopped) {
          setStatus("connecting");
          schedule(retryFromServer ?? MIN_RETRY_MS);
        }
      } catch {
        controller = null;
        if (stopped || currentController.signal.aborted) return;
        recordFailure(retryFromServer);
      }
    }

    function pauseOrResume(): void {
      if (!isVisibleAndOnline()) {
        clearTimer();
        controller?.abort();
        controller = null;
        setStatus("paused");
        return;
      }
      schedule(0);
    }

    document.addEventListener("visibilitychange", pauseOrResume);
    window.addEventListener("online", pauseOrResume);
    window.addEventListener("offline", pauseOrResume);
    pauseOrResume();
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      controller = null;
      document.removeEventListener("visibilitychange", pauseOrResume);
      window.removeEventListener("online", pauseOrResume);
      window.removeEventListener("offline", pauseOrResume);
    };
  }, [conversationScope, dispatch, onUnauthorized, userId]);

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let inFlight = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const presenceKey = `${PRESENCE_KEY_PREFIX}${userId}`;
    // Keep the cadence across effect remounts and same-tab page reloads. This
    // contains only advisory timing, never credentials or authoritative state.
    const savedDeadline = Number(storageGet(presenceKey));
    let nextHeartbeatAt = Number.isFinite(savedDeadline) && savedDeadline > Date.now() && savedDeadline <= Date.now() + 86_400_000
      ? savedDeadline : 0;
    const clearTimer = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    const schedule = () => {
      clearTimer();
      if (!stopped && isVisibleAndOnline()) timer = window.setTimeout(() => { void heartbeat(); }, Math.max(0, nextHeartbeatAt - Date.now()));
    };
    const deferHeartbeat = (delayMs: number) => {
      nextHeartbeatAt = Date.now() + delayMs;
      storageSet(presenceKey, String(nextHeartbeatAt));
    };
    async function heartbeat(): Promise<void> {
      if (stopped || inFlight || !isVisibleAndOnline()) return;
      if (Date.now() < nextHeartbeatAt) { schedule(); return; }
      inFlight = true;
      deferHeartbeat(PRESENCE_INTERVAL_MS);
      controller = new AbortController();
      try {
        await apiRequest<unknown>("/api/presence", { method: "POST", signal: controller.signal });
      } catch (error) {
        // Presence is advisory; stream and product actions remain available.
        if (error instanceof NexusApiError && error.status === 429) {
          deferHeartbeat(Math.max(PRESENCE_INTERVAL_MS, error.retryAfterMs ?? 60_000));
        }
      } finally {
        controller = null;
        inFlight = false;
        schedule();
      }
    }
    const onLifecycle = () => {
      if (!isVisibleAndOnline()) { clearTimer(); controller?.abort(); return; }
      if (!inFlight) schedule();
    };
    document.addEventListener("visibilitychange", onLifecycle);
    window.addEventListener("online", onLifecycle);
    window.addEventListener("offline", onLifecycle);
    // A task boundary cancels the development Strict Mode probe before it can
    // send a duplicate heartbeat. Lifecycle events still honor the same deadline.
    schedule();
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onLifecycle);
      window.removeEventListener("online", onLifecycle);
      window.removeEventListener("offline", onLifecycle);
    };
  }, [userId]);

  const value = useMemo<EngagementStreamValue>(() => ({
    status,
    fallbackActive,
    typingIndicators,
    onlineUserIds,
    setConversationScope,
    subscribe,
    refreshPresence,
  }), [fallbackActive, onlineUserIds, refreshPresence, setConversationScope, status, subscribe, typingIndicators]);

  return <EngagementStreamContext.Provider value={value}>{children}</EngagementStreamContext.Provider>;
}

export function useEngagementStream(): EngagementStreamValue {
  return useContext(EngagementStreamContext);
}

export function useEngagementInvalidation(
  types: readonly EngagementInvalidationType[],
  listener: EngagementListener,
): void {
  const { subscribe } = useEngagementStream();
  const listenerRef = useRef(listener);
  useEffect(() => { listenerRef.current = listener; }, [listener]);
  const key = types.join("\u0000");
  useEffect(() => {
    const forward: EngagementListener = (event) => listenerRef.current(event);
    const unsubscribes = types.map((type) => subscribe(type, forward));
    return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
  // The key intentionally captures the ordered event contract without making
  // callers memoize a short literal array.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, subscribe]);
}

export function usePresenceSnapshot(userIds: readonly string[]): ReadonlySet<string> {
  const { onlineUserIds, refreshPresence } = useEngagementStream();
  const key = [...new Set(userIds)].filter(Boolean).slice(0, 50).join("\u0000");
  const ids = useMemo(() => key ? key.split("\u0000") : [], [key]);
  useEffect(() => {
    if (ids.length === 0) return;
    let stopped = false;
    let inFlight = false;
    let timer: number | undefined;
    const schedule = () => {
      if (!stopped && isVisibleAndOnline()) timer = window.setTimeout(() => { void run(); }, PRESENCE_INTERVAL_MS);
    };
    async function run(): Promise<void> {
      if (stopped || inFlight || !isVisibleAndOnline()) return;
      inFlight = true;
      try { await refreshPresence(ids); } catch { /* Keep the last privacy-filtered snapshot. */ }
      finally { inFlight = false; schedule(); }
    }
    const lifecycle = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (isVisibleAndOnline()) void run();
    };
    document.addEventListener("visibilitychange", lifecycle);
    window.addEventListener("focus", lifecycle);
    window.addEventListener("online", lifecycle);
    void run();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", lifecycle);
      window.removeEventListener("focus", lifecycle);
      window.removeEventListener("online", lifecycle);
    };
  }, [ids, refreshPresence]);
  return onlineUserIds;
}
