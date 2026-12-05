"use client";

import { FormEvent, Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowDown,
  Archive,
  Ban,
  BellOff,
  ChevronDown,
  Copy,
  Flag,
  FileText,
  Paperclip,
  Info,
  Mail,
  MoveRight,
  Pencil,
  Search,
  Send,
  Reply,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  SquarePen,
  Star,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { apiRequest, NexusApiError } from "./api-client";
import { adaptAnonymousIntroductions, adaptConversationMessages, adaptConversations } from "./data-adapters";
import type { AnonymousIntroductionSummary, ChatMessage, ConversationSummary } from "./types";
import { attachmentSize, attachmentUploadError, MESSAGE_UPLOAD_ACCEPT, parseUploadedMessageAttachment, type UploadedMessageAttachment } from "./message-media-data";
import { MessageReceipt, PrivateMessageMedia } from "./message-media";
import { useDeliveredMessages, useVisibleMessageReads } from "./use-message-receipts";
import { Avatar, Button, EmptyState, LoadingState, Tag } from "./ui";
import { ResourceDialog } from "./resource-dialog";
import { EmojiPicker, NewConversationDialog } from "./message-compose-tools";
import { AnonymousRequestsPanel } from "./anonymous-requests-panel";
import {
  useEngagementInvalidation,
  useEngagementStream,
  usePresenceSnapshot,
} from "./use-engagement-stream";
import { useTypingSignal } from "./use-typing-signal";
import styles from "./messages-workspace.module.css";
import { dispatchMessagesChanged } from "./notification-events";
import { MessageActionMenu, type MessageMenuItem } from "./message-action-menu";
import { useMessageScroll } from "./use-message-scroll";
import { CompactReactionPicker, messageReactionChoices } from "./compact-reaction-picker";

type MessagePage = { messages: ChatMessage[]; nextCursor: string | null; pages: number; historyClearedAt: string | null };
type InboxConversation = ConversationSummary & { muted: boolean };
type InboxState = NonNullable<ConversationSummary["inbox"]>;
const defaultInbox: InboxState = { starred: false, archived: false, folder: "FOCUSED", markedUnread: false };

function subscribeToMessageLayout(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

function messageLayout() {
  if (typeof window.matchMedia !== "function") return 0;
  return window.matchMedia("(max-width: 700px)").matches ? 2 : window.matchMedia("(max-width: 1149px)").matches ? 1 : 0;
}

function serverMessageLayout() { return 0; }
type StagedImage = {
  clientId: string;
  id?: string;
  file: File;
  previewUrl: string;
  localUrl?: string;
  altText: string;
  progress: number;
  state: "uploading" | "ready" | "error";
  error?: string;
  controller?: AbortController;
};

function uploadPrivateImage(conversationId: string, file: File, signal: AbortSignal, onProgress: (progress: number) => void): Promise<UploadedMessageAttachment> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException("Upload cancelled", "AbortError")); return; }
    const request = new XMLHttpRequest();
    request.open("POST", `/api/conversations/${encodeURIComponent(conversationId)}/attachments`);
    request.responseType = "json";
    request.withCredentials = true;
    request.timeout = 60_000;
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.onload = () => {
      signal.removeEventListener("abort", abort);
      const response = request.response as { data?: { attachment?: unknown }; error?: { message?: string } } | null;
      const attachment = parseUploadedMessageAttachment(response?.data?.attachment);
      if (request.status >= 200 && request.status < 300 && attachment) resolve(attachment);
      else reject(new NexusApiError(response?.error?.message ?? "This attachment could not be uploaded. Please retry.", request.status));
    };
    request.ontimeout = () => { signal.removeEventListener("abort", abort); reject(new NexusApiError("The upload timed out. Check your connection and retry.", 0, "TIMEOUT")); };
    request.onerror = () => { signal.removeEventListener("abort", abort); reject(new NexusApiError("We couldn’t reach Kinlume. Check your connection and retry.", 0, "NETWORK_ERROR")); };
    request.onabort = () => { signal.removeEventListener("abort", abort); reject(new DOMException("Upload cancelled", "AbortError")); };
    const form = new FormData();
    form.append("file", file);
    request.send(form);
  });
}

function ConversationAvatar({ conversation, size = "md" }: { conversation: ConversationSummary; size?: "sm" | "md" | "lg" }) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const photo = conversation.anonymousOrigin && conversation.identityHidden ? undefined : conversation.avatarUrl ?? undefined;
  return <Avatar initials={conversation.initials} name={conversation.name} accent={conversation.accent} size={size} src={photo !== failedPhoto ? photo : undefined} onPhotoError={() => setFailedPhoto(photo ?? null)} />;
}

function pageCursor(payload: unknown) {
  return typeof payload === "object" && payload !== null && "nextCursor" in payload && typeof payload.nextCursor === "string" ? payload.nextCursor : null;
}

function pageHistoryCutoff(payload: unknown): string | null {
  const value = typeof payload === "object" && payload !== null && "historyClearedAt" in payload ? payload.historyClearedAt : null;
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

async function readMessageHistory(conversationId: string, userId: string, query: string, depth: number, anonymous: boolean, signal?: AbortSignal, oldest?: ChatMessage): Promise<MessagePage> {
  let cursor: string | null = null;
  let pages = 0;
  let messages: ChatMessage[] = [];
  let historyClearedAt: string | null = null;
  const cursors = new Set<string>();
  do {
    const params = new URLSearchParams({ limit: "60" });
    if (query) params.set("q", query);
    if (cursor) params.set("cursor", cursor);
    const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/messages?${params}`, signal ? { signal } : undefined);
    const cutoff = pageHistoryCutoff(payload);
    if (cutoff && (!historyClearedAt || cutoff > historyClearedAt)) historyClearedAt = cutoff;
    messages = [...adaptConversationMessages(payload, userId, anonymous, conversationId), ...messages];
    if (historyClearedAt) messages = messages.filter((message) => message.createdAt > historyClearedAt!);
    pages += 1;
    cursor = pageCursor(payload);
    if (cursor && cursors.has(cursor)) throw new Error("Message history returned a repeated cursor.");
    if (cursor) cursors.add(cursor);
    const first = messages[0];
    const reachedOldest = !oldest?.createdAt || Boolean(first && (first.createdAt < oldest.createdAt || (first.createdAt === oldest.createdAt && first.id <= oldest.id)));
    if (pages >= depth && reachedOldest) break;
  } while (cursor);
  return { messages: [...new Map(messages.map((message) => [message.id, message])).values()], nextCursor: cursor, pages, historyClearedAt };
}

function mergeLatestMessages(previous: ChatMessage[], latest: ChatMessage[], historyClearedAt: string | null) {
  const boundary = latest[0];
  if (!boundary) return [];
  return [...previous.filter((message) => (!historyClearedAt || message.createdAt > historyClearedAt) && (message.createdAt < boundary.createdAt || (message.createdAt === boundary.createdAt && message.id < boundary.id))), ...latest];
}

function anonymousActionError(error: unknown, fallback: string): string {
  if (error instanceof NexusApiError) return error.message;
  if (error instanceof Error && error.message.startsWith("The server returned an unexpected response.")) return error.message;
  return fallback;
}

export function MessagesWorkspace({ initialConversationId = "", initialAnonymousIntroductionId = "" }: { initialConversationId?: string; initialAnonymousIntroductionId?: string }) {
  const acknowledgeDelivery = useDeliveredMessages();
  const engagement = useEngagementStream();
  const setConversationScope = engagement.setConversationScope;
  const [currentUserId, setCurrentUserId] = useState("");
  const [conversations, setConversations] = useState<InboxConversation[]>([]);
  const [workspaceView, setWorkspaceView] = useState<"conversations" | "requests">(initialAnonymousIntroductionId ? "requests" : "conversations");
  const [anonymousIntroductions, setAnonymousIntroductions] = useState<AnonymousIntroductionSummary[]>([]);
  const [anonymousRequestsLoading, setAnonymousRequestsLoading] = useState(true);
  const [anonymousRequestsError, setAnonymousRequestsError] = useState("");
  const [anonymousRequestRefresh, setAnonymousRequestRefresh] = useState(0);
  const [anonymousRequestRevision, setAnonymousRequestRevision] = useState(0);
  const [anonymousRequestListAvailable, setAnonymousRequestListAvailable] = useState(false);
  const [activeId, setActiveId] = useState(initialConversationId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [inboxFolder, setInboxFolder] = useState<"FOCUSED" | "OTHER">("FOCUSED");
  const [inboxFilter, setInboxFilter] = useState<"all" | "unread" | "starred" | "archived" | "drafts">("all");
  const [newMessageOpen, setNewMessageOpen] = useState(false);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [inboxNotice, setInboxNotice] = useState("");
  const [deleteChat, setDeleteChat] = useState<{ id: string; name: string; clientMutationId: string } | null>(null);
  const [deletingChat, setDeletingChat] = useState(false);
  const [deleteChatError, setDeleteChatError] = useState("");
  const [reactionTarget, setReactionTarget] = useState<string | null>(null);
  const [reactionBusy, setReactionBusy] = useState(false);
  const [reactionError, setReactionError] = useState("");
  const reactionAnchorRef = useRef<HTMLButtonElement>(null);
  const reactionTargetRef = useRef<string | null>(null);
  const reactionLock = useRef(false);
  const reactionPickerId = useId();
  const [viewerAvatar, setViewerAvatar] = useState<string | null>(null);
  const [viewerName, setViewerName] = useState("");
  const draft = drafts[activeId] ?? "";
  const [search, setSearch] = useState("");
  const [live, setLive] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(Boolean(initialConversationId));
  const layout = useSyncExternalStore(subscribeToMessageLayout, messageLayout, serverMessageLayout);
  const conversationVisible = workspaceView === "conversations" && (layout !== 2 || mobileThreadOpen) && !(detailsOpen && layout !== 0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [listRefresh, setListRefresh] = useState(0);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageSearchDraft, setMessageSearchDraft] = useState("");
  const [messageQuery, setMessageQuery] = useState("");
  const [conversationAction, setConversationAction] = useState<"mute" | "reveal" | "end" | "block" | "summary" | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [conversationSummary, setConversationSummary] = useState("");
  const [messagesLoading, setMessagesLoading] = useState(true);
  const [messagesError, setMessagesError] = useState("");
  const [messageRefresh, setMessageRefresh] = useState(0);
  const [missingConversation, setMissingConversation] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [messageDialog, setMessageDialog] = useState<{ mode: "edit" | "delete"; conversationId: string; message: ChatMessage } | null>(null);
  const [editedBody, setEditedBody] = useState("");
  const [messageActionBusy, setMessageActionBusy] = useState(false);
  const [messageActionError, setMessageActionError] = useState("");
  const [stagedImages, setStagedImages] = useState<StagedImage[]>([]);
  const [anonymousConfirmation, setAnonymousConfirmation] = useState<"end" | "block" | null>(null);
  const [anonymousClock, setAnonymousClock] = useState(() => Date.now());
  const [engagementRevision, setEngagementRevision] = useState(0);
  const messageRevision = useRef(0);
  const conversationRevision = useRef(0);
  const anonymousTruthRevision = useRef(0);
  const conversationActionLock = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const detailsTriggerRef = useRef<HTMLButtonElement>(null);
  const conversationMenuRef = useRef<HTMLButtonElement>(null);
  const detailsReturnFocus = useRef<HTMLButtonElement | null>(null);
  const detailsCloseRef = useRef<HTMLButtonElement>(null);
  const chatHeadingRef = useRef<HTMLHeadingElement>(null);
  const messageSearchRef = useRef<HTMLInputElement>(null);
  const conversationButtons = useRef(new Map<string, HTMLButtonElement>());
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const historyDepth = useRef(1);
  const historyCutoff = useRef<string | null>(null);
  const historyScope = useRef("");
  const loadedMessages = useRef<ChatMessage[]>([]);
  const activeThread = useRef(activeId);
  const scrollAfterUpdate = useRef<"bottom" | { top: number; height: number } | null>("bottom");
  const pendingMessageMutations = useRef(new Map<string, { signature: string; id: string }>());
  const stagedImagesRef = useRef<StagedImage[]>([]);
  const suppressedReads = useRef(new Set<string>());
  const pendingReads = useRef(new Map<string, Promise<unknown>>());
  const inboxLock = useRef(false);
  const deleteChatLock = useRef(false);
  const dismissedThreads = useRef(new Set<string>());
  const reopenedEmptyThread = useRef<InboxConversation | null>(null);
  useEffect(() => { stagedImagesRef.current = stagedImages; }, [stagedImages]);
  useEffect(() => () => {
    for (const image of stagedImagesRef.current) {
      image.controller?.abort();
      if (image.localUrl) URL.revokeObjectURL(image.localUrl);
    }
  }, []);
  useEngagementInvalidation(["conversation.changed", "connections.changed", "resource.revoked", "reset"], (event) => {
    setEngagementRevision((value) => value + 1);
    if (event.type !== "conversation.changed") setListRefresh((value) => value + 1);
  });
  useEffect(() => { activeThread.current = activeId; }, [activeId]);
  useEffect(() => {
    setConversationScope(workspaceView === "conversations" && activeId ? activeId : null);
    return () => setConversationScope(null);
  }, [activeId, setConversationScope, workspaceView]);
  useLayoutEffect(() => {
    loadedMessages.current = messages;
    if (!conversationVisible) return;
    const stream = streamRef.current; const position = scrollAfterUpdate.current;
    if (stream && position) stream.scrollTop = position === "bottom" ? stream.scrollHeight : position.top + stream.scrollHeight - position.height;
    scrollAfterUpdate.current = null;
  }, [conversationVisible, messages]);
  const { awayFromLatest, newMessageCount, jumpToLatest } = useMessageScroll({ streamRef, messages, scope: `${activeId}:${messageQuery}`, enabled: conversationVisible && !messagesLoading, searchActive: Boolean(messageQuery) });

  function setDraft(value: string | ((previous: string) => string)) {
    setDrafts((current) => ({ ...current, [activeId]: typeof value === "function" ? value(current[activeId] ?? "") : value }));
  }

  const readConversation = useCallback(function readConversation(id: string, signal?: AbortSignal, messageIds?: string[]): Promise<unknown> {
    if (suppressedReads.current.has(id)) return messageIds?.length ? Promise.reject(new Error("Read marking is paused")) : Promise.resolve();
    const pending = pendingReads.current.get(id);
    if (pending) return messageIds?.length ? pending.then(
      () => readConversation(id, signal, messageIds),
      // A failed inbox-watermark update must not discard the separate proof
      // that these exact messages were visible. Its retry remains fallible.
      () => readConversation(id, signal, messageIds),
    ) : pending;
    const request = apiRequest(`/api/conversations/${encodeURIComponent(id)}/read`, { method: "POST", signal, body: JSON.stringify(messageIds?.length ? { messageIds } : {}) }).then((result) => { dispatchMessagesChanged(); return result; }).finally(() => {
      if (pendingReads.current.get(id) === request) pendingReads.current.delete(id);
    });
    pendingReads.current.set(id, request);
    return request;
  }, []);

  const acknowledgeRead = useCallback((id: string, ids: string[]) => readConversation(id, undefined, ids), [readConversation]);
  useVisibleMessageReads({ conversationId: activeId, messages, visible: conversationVisible && !messagesLoading && !messagesError, streamRef, onRead: acknowledgeRead });

  function disposeStagedImages(conversationId: string, abandon: boolean) {
    const current = stagedImagesRef.current;
    stagedImagesRef.current = [];
    setStagedImages([]);
    for (const image of current) {
      image.controller?.abort();
      if (image.localUrl) URL.revokeObjectURL(image.localUrl);
      if (abandon && image.id) {
        void apiRequest(`/api/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(image.id)}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
      }
    }
  }

  function updateStagedImage(clientId: string, update: Partial<StagedImage>) {
    const next = stagedImagesRef.current.map((item) => item.clientId === clientId ? { ...item, ...update } : item);
    stagedImagesRef.current = next;
    setStagedImages(next);
  }

  async function beginImageUpload(image: StagedImage, conversationId: string) {
    const controller = new AbortController();
    updateStagedImage(image.clientId, { controller, state: "uploading", progress: 0, error: undefined });
    try {
      const uploaded = await uploadPrivateImage(conversationId, image.file, controller.signal, (progress) => {
        updateStagedImage(image.clientId, { progress });
      });
      if (activeThread.current !== conversationId || !stagedImagesRef.current.some((item) => item.clientId === image.clientId)) {
        void apiRequest(`/api/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(uploaded.id)}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
        return;
      }
      if (image.localUrl) URL.revokeObjectURL(image.localUrl);
      updateStagedImage(image.clientId, { id: uploaded.id, previewUrl: uploaded.previewUrl, localUrl: undefined, controller: undefined, state: "ready", progress: 100 });
    } catch (uploadError) {
      if (uploadError instanceof DOMException && uploadError.name === "AbortError") return;
      updateStagedImage(image.clientId, { controller: undefined, state: "error", error: uploadError instanceof Error ? uploadError.message : "This attachment could not be uploaded." });
    }
  }

  function selectImages(files: FileList | null) {
    if (!files || !activeId) return;
    const available = Math.max(0, 4 - stagedImagesRef.current.length);
    const accepted = [...files].slice(0, available);
    if (files.length > available) setError("A message can contain at most four attachments.");
    for (const file of accepted) {
      const validationError = attachmentUploadError(file);
      if (validationError) {
        setError(validationError);
        continue;
      }
      const localUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      const image: StagedImage = { clientId: crypto.randomUUID(), file, previewUrl: localUrl ?? "", localUrl, altText: "", progress: 0, state: "uploading" };
      stagedImagesRef.current = [...stagedImagesRef.current, image];
      setStagedImages((items) => [...items, image]);
      void beginImageUpload(image, activeId);
    }
  }

  function removeStagedImage(image: StagedImage) {
    image.controller?.abort();
    if (image.localUrl) URL.revokeObjectURL(image.localUrl);
    const next = stagedImagesRef.current.filter((item) => item.clientId !== image.clientId);
    stagedImagesRef.current = next;
    setStagedImages(next);
    if (image.id && activeId) void apiRequest(`/api/conversations/${encodeURIComponent(activeId)}/attachments/${encodeURIComponent(image.id)}`, { method: "DELETE" }).catch(() => setError("The staged attachment will be removed automatically after it expires."));
  }

  const shouldRefreshAnonymousTruth = workspaceView === "requests"
    || conversations.some((item) => item.anonymousOrigin && item.identityHidden)
    || anonymousIntroductions.some((item) => item.status === "PENDING");

  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/api/me").then((payload) => {
      if (!active || typeof payload !== "object" || payload === null) return;
      const root = payload as Record<string, unknown>;
      const user = typeof root.user === "object" && root.user !== null ? root.user as Record<string, unknown> : root;
      const id = typeof user.id === "string" ? user.id : "";
      const profile = typeof user.profile === "object" && user.profile !== null ? user.profile as Record<string, unknown> : null;
      setViewerAvatar(typeof profile?.avatarUrl === "string" ? profile.avatarUrl : null);
      setViewerName([profile?.firstName, profile?.lastName].filter((part): part is string => typeof part === "string" && Boolean(part.trim())).map((part) => part.trim()).join(" "));
      if (!id) {
        setLoadError("Kinlume could not identify the signed-in account.");
        setLoading(false);
        return;
      }
      setCurrentUserId(id);
      return Promise.allSettled([apiRequest<unknown>("/api/conversations"), apiRequest<unknown>("/api/anonymous-introductions")]).then(async ([conversationResult, introductionResult]) => {
        if (!active) return;
        if (conversationResult.status === "rejected") throw conversationResult.reason;
        let adapted = adaptConversations(conversationResult.value, id);
        // A connection can reopen an empty, viewer-cleared history. Resolve the
        // requested conversation through the same authorized detail endpoint.
        const requestedId = dismissedThreads.current.has(initialConversationId) ? "" : initialConversationId;
        if (requestedId && !adapted.some((item) => item.id === requestedId)) {
          try {
            const detail = await apiRequest<{ conversation: unknown }>(`/api/conversations/${encodeURIComponent(requestedId)}`);
            const requested = adaptConversations({ conversations: [detail.conversation] }, id).find((item) => item.id === requestedId);
            if (requested) { adapted = [requested, ...adapted]; reopenedEmptyThread.current = requested; }
          } catch { /* The empty state below handles an unavailable or revoked link. */ }
          if (!active) return;
        }
        setConversations(adapted);
        const introductionPayload = introductionResult.status === "fulfilled" ? introductionResult.value : null;
        const introductionRoot = typeof introductionPayload === "object" && introductionPayload !== null ? introductionPayload as Record<string, unknown> : null;
        if (introductionRoot && Array.isArray(introductionRoot.introductions)) {
          setAnonymousIntroductions(adaptAnonymousIntroductions(introductionPayload));
          setAnonymousRequestsError("");
          setAnonymousRequestListAvailable(true);
        } else {
          setAnonymousIntroductions([]);
          setAnonymousRequestsError("Kinlume could not verify anonymous request authorization. Hidden conversations remain read-only until this list is available.");
          setAnonymousRequestListAvailable(false);
        }
        setAnonymousRequestRevision((value) => value + 1);
        setAnonymousRequestsLoading(false);
        const requestedConversationExists = !requestedId || adapted.some((item) => item.id === requestedId);
        setMissingConversation(!requestedConversationExists);
        const retainedConversationId = adapted.some((item) => item.id === activeThread.current) ? activeThread.current : "";
        const nextActiveId = requestedConversationExists ? requestedId || retainedConversationId || adapted.find((item) => !item.inbox?.archived && item.inbox?.folder !== "OTHER")?.id || "" : "";
        setMessagesLoading(Boolean(nextActiveId));
        setMessagesError("");
        // A stream reset can refresh the inbox without changing its active ID.
        // Pair the loading state with an explicit history refresh in that case.
        if (nextActiveId) setMessageRefresh((value) => value + 1);
        setActiveId(nextActiveId);
        setLive(true);
        setLoading(false);
      });
    }).catch(() => { if (active) { setLoadError("Kinlume could not load your live conversations."); setLoading(false); } });
    return () => { active = false; };
  }, [anonymousRequestRefresh, initialConversationId, listRefresh]);

  const activeConversationIsAnonymous = conversations.some((item) => item.id === activeId && item.anonymousOrigin);

  useEffect(() => {
    if (!live || !activeId) return;
    let active = true;
    const scope = `${activeId}:${messageQuery}`;
    if (historyScope.current !== scope) {
      historyScope.current = scope; historyDepth.current = 1; historyCutoff.current = null; loadedMessages.current = [];
      scrollAfterUpdate.current = "bottom";
    }
    const controller = new AbortController();
    const revision = ++messageRevision.current;
    readMessageHistory(activeId, currentUserId, messageQuery, historyDepth.current, activeConversationIsAnonymous, controller.signal, historyDepth.current > 1 ? loadedMessages.current[0] : undefined).then((payload) => {
      if (!active) return;
      if (revision !== messageRevision.current) return;
      acknowledgeDelivery(activeId, payload.messages);
      historyCutoff.current = payload.historyClearedAt;
      setMessages(payload.messages); setNextCursor(payload.nextCursor); historyDepth.current = payload.pages;
      setHistoryExpanded(payload.pages > 1);
      setMessagesError(""); setHistoryError(""); setOlderLoading(false);
      setMessagesLoading(false);
      if (conversationVisible && document.visibilityState !== "hidden" && !suppressedReads.current.has(activeId)) {
        setConversations((items) => items.map((item) => item.id === activeId ? { ...item, unread: 0, inbox: { ...(item.inbox ?? defaultInbox), markedUnread: false } } : item));
        void readConversation(activeId).catch(() => undefined);
      }
    }).catch((requestError: unknown) => { if (active) { setMessages([]); setMessagesError(requestError instanceof NexusApiError ? requestError.message : "This conversation could not be loaded."); setMessagesLoading(false); } });
    return () => { active = false; controller.abort(); };
  }, [acknowledgeDelivery, activeConversationIsAnonymous, activeId, conversationVisible, currentUserId, live, messageQuery, messageRefresh, readConversation]);

  useEffect(() => {
    if (!live || !currentUserId || messagesLoading) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const schedule = () => {
      if (!stopped && engagement.fallbackActive) timer = setTimeout(() => { void refresh(); }, 5000);
    };
    async function refresh() {
      if (stopped || inFlight) return;
      if (timer) clearTimeout(timer);
      if (document.visibilityState === "hidden") { schedule(); return; }
      inFlight = true;
      const revision = messageRevision.current;
      const inboxRevision = conversationRevision.current;
      const truthRevision = shouldRefreshAnonymousTruth ? ++anonymousTruthRevision.current : anonymousTruthRevision.current;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      try {
        const [conversationPayload, messagePayload, anonymousTruth] = await Promise.all([
          apiRequest<unknown>("/api/conversations", { signal }),
          activeId ? readMessageHistory(activeId, currentUserId, messageQuery, 1, activeConversationIsAnonymous, signal) : Promise.resolve(null),
          shouldRefreshAnonymousTruth
            ? apiRequest<unknown>("/api/anonymous-introductions", { signal })
              .then((payload) => ({ ok: true as const, payload }))
              .catch(() => ({ ok: false as const }))
            : Promise.resolve(null),
        ]);
        if (stopped) return;
        const nextConversations = adaptConversations(conversationPayload, currentUserId);
        // A valid connection link can open a cleared conversation to compose a
        // new message. Retain it only while its history remains authorized.
        const reopened = reopenedEmptyThread.current;
        if (reopened?.id === activeId && messagePayload && !nextConversations.some((item) => item.id === activeId)) nextConversations.unshift(reopened);
        else if (reopened && nextConversations.some((item) => item.id === reopened.id)) reopenedEmptyThread.current = null;
        const unread = nextConversations.find((item) => item.id === activeId)?.unread;
        const visibleConversations = nextConversations.map((item) => conversationVisible && item.id === activeId && !suppressedReads.current.has(activeId) ? { ...item, unread: 0, inbox: { ...(item.inbox ?? defaultInbox), markedUnread: false } } : item);
        if (inboxRevision === conversationRevision.current) {
          setConversations((previous) => JSON.stringify(previous) === JSON.stringify(visibleConversations) ? previous : visibleConversations);
        }
        if (anonymousTruth && truthRevision === anonymousTruthRevision.current) {
          const truthPayload = anonymousTruth.ok ? anonymousTruth.payload : null;
          const truthRoot = typeof truthPayload === "object" && truthPayload !== null ? truthPayload as Record<string, unknown> : null;
          if (truthRoot && Array.isArray(truthRoot.introductions)) {
            setAnonymousIntroductions(adaptAnonymousIntroductions(truthPayload));
            setAnonymousRequestListAvailable(true);
            setAnonymousRequestsError("");
          } else {
            setAnonymousIntroductions([]);
            setAnonymousRequestListAvailable(false);
            setAnonymousRequestsError("Kinlume could not verify anonymous request authorization. Hidden conversations remain read-only until this list is available.");
          }
          setAnonymousRequestRevision((value) => value + 1);
        }
        if (activeId && !nextConversations.some((item) => item.id === activeId)) {
          disposeStagedImages(activeId, true); setActiveId(""); setMessages([]); setMessageDialog(null); setMissingConversation(true);
        } else if (activeId && messagePayload && revision === messageRevision.current) {
          const nextMessages = messagePayload.messages;
          acknowledgeDelivery(activeId, nextMessages);
          if (messagePayload.historyClearedAt !== historyCutoff.current) {
            historyCutoff.current = messagePayload.historyClearedAt;
            historyDepth.current = 1; setHistoryExpanded(false);
            setConversationSummary(""); setMessageDialog(null); setReactionTarget(null);
            setReplyDrafts((current) => { const next = { ...current }; delete next[activeId]; return next; });
          }
          const stream = streamRef.current;
          if (stream && stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60) scrollAfterUpdate.current = "bottom";
          // Each automatic poll reads only the latest page. Earlier loaded
          // pages remain available and can be refreshed explicitly on demand.
          setMessages((previous) => {
            const merged = historyDepth.current > 1 ? mergeLatestMessages(previous, nextMessages, messagePayload.historyClearedAt) : nextMessages;
            return JSON.stringify(previous) === JSON.stringify(merged) ? previous : merged;
          });
          if (historyDepth.current === 1) setNextCursor(messagePayload.nextCursor);
          setMessagesError("");
        }
        if (activeId && unread && conversationVisible) {
          await readConversation(activeId, signal);
        }
        if (!stopped) setSyncError("");
      } catch (requestError: unknown) {
        if (stopped) return;
        if (requestError instanceof NexusApiError && requestError.status === 401) {
          stopped = true;
          setLive(false);
          setSessionExpired(true);
          setLoadError("Your session is no longer available. Sign in again to continue messaging.");
        } else if (requestError instanceof NexusApiError && [403, 404].includes(requestError.status) && activeId) {
          disposeStagedImages(activeId, true); setMessages([]); setActiveId(""); setMessageDialog(null); setMissingConversation(true);
        } else {
          setSyncError("Updates are temporarily delayed. Reconnecting automatically…");
        }
      } finally {
        inFlight = false;
        schedule();
      }
    }
    const refreshOnFocus = () => { if (engagement.fallbackActive) void refresh(); };
    window.addEventListener("focus", refreshOnFocus);
    document.addEventListener("visibilitychange", refreshOnFocus);
    if (engagementRevision > 0) void refresh();
    else schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      controller.abort();
      window.removeEventListener("focus", refreshOnFocus);
      document.removeEventListener("visibilitychange", refreshOnFocus);
    };
  }, [acknowledgeDelivery, readConversation, activeConversationIsAnonymous, activeId, conversationVisible, currentUserId, engagement.fallbackActive, engagementRevision, live, messageQuery, messagesLoading, shouldRefreshAnonymousTruth]);

  const activeConversation = conversations.find((conversation) => conversation.id === activeId);
  const showDetails = detailsOpen && Boolean(activeConversation) && workspaceView === "conversations";
  useEffect(() => {
    if (!showDetails) return;
    detailsCloseRef.current?.focus();
    const trigger = detailsReturnFocus.current ?? detailsTriggerRef.current;
    function dismissDetails(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); setDetailsOpen(false); }
    }
    document.addEventListener("keydown", dismissDetails);
    return () => {
      document.removeEventListener("keydown", dismissDetails);
      if (trigger?.isConnected) trigger.focus();
    };
  }, [showDetails]);
  useEffect(() => {
    if (mobileThreadOpen) chatHeadingRef.current?.focus();
  }, [mobileThreadOpen, activeId]);
  useEffect(() => {
    if (messageSearchOpen && !showDetails) messageSearchRef.current?.focus();
  }, [messageSearchOpen, showDetails]);
  const muted = activeConversation?.muted === true;
  const anonymousOrigin = activeConversation?.anonymousOrigin === true;
  const identityHidden = anonymousOrigin && activeConversation?.identityHidden === true;
  useEffect(() => {
    if (!activeConversation?.expiresAt || activeConversation.status !== "ACTIVE") return;
    const expiresAt = new Date(activeConversation.expiresAt).getTime();
    if (!Number.isFinite(expiresAt)) return;
    const remaining = Math.max(0, expiresAt - Date.now());
    const timer = window.setTimeout(() => setAnonymousClock(Date.now()), Math.min(remaining + 1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [activeConversation?.expiresAt, activeConversation?.status]);
  const anonymousExpiry = activeConversation?.expiresAt ? new Date(activeConversation.expiresAt).getTime() : Number.NaN;
  const anonymousExpired = Boolean(activeConversation?.expiresAt && Number.isFinite(anonymousExpiry) && anonymousExpiry <= anonymousClock);
  const hiddenWindowAuthorized = !identityHidden || (Number.isFinite(anonymousExpiry) && anonymousExpiry > anonymousClock);
  const anonymousTerminal = anonymousOrigin && (activeConversation?.status !== "ACTIVE" || anonymousExpired);
  const acceptedAnonymousAssociation = Boolean(identityHidden && anonymousRequestListAvailable && anonymousIntroductions.some((introduction) => introduction.status === "ACCEPTED" && introduction.conversationId === activeId));
  const canWriteConversation = Boolean(activeConversation && !anonymousTerminal && hiddenWindowAuthorized && (!identityHidden || acceptedAnonymousAssociation));
  const canAttachImages = canWriteConversation && !identityHidden;
  const canRevealIdentity = Boolean(identityHidden && acceptedAnonymousAssociation && hiddenWindowAuthorized && !anonymousTerminal);
  const anonymousReadOnlyReason = anonymousOrigin && anonymousTerminal
    ? "This anonymous conversation has ended. New messages and identity reveal are disabled."
    : !identityHidden ? ""
      : !anonymousRequestListAvailable ? "Kinlume could not verify this anonymous conversation. Messaging and identity reveal remain disabled; safety controls stay available."
        : !acceptedAnonymousAssociation ? "This legacy anonymous conversation is read-only because no accepted request association is available."
          : !hiddenWindowAuthorized ? "This anonymous conversation has no verifiable active time window. Messaging and identity reveal remain disabled."
          : "";
  const peerPresence = usePresenceSnapshot(activeConversation?.peerId ? [activeConversation.peerId] : []);
  const peerOnline = Boolean(activeConversation?.peerId && peerPresence.has(activeConversation.peerId));
  const stopTyping = useTypingSignal({
    conversationId: activeId,
    enabled: live && conversationVisible && canWriteConversation,
    activity: draft,
  });
  const filtered = useMemo(() => conversations.filter((conversation) => {
    const inbox = conversation.inbox ?? defaultInbox;
    if (inboxFilter === "archived" ? !inbox.archived : inbox.archived) return false;
    if (inboxFilter === "all" && inbox.folder !== inboxFolder) return false;
    if (inboxFilter === "unread" && !conversation.unread) return false;
    if (inboxFilter === "starred" && !inbox.starred) return false;
    if (inboxFilter === "drafts" && !drafts[conversation.id]?.trim() && !replyDrafts[conversation.id]) return false;
    return `${conversation.name} ${conversation.headline ?? ""} ${conversation.preview}`.toLowerCase().includes(search.toLowerCase());
  }), [conversations, drafts, inboxFilter, inboxFolder, replyDrafts, search]);
  const replyToId = replyDrafts[activeId] || undefined;
  const replyMessage = replyToId ? messages.find((item) => item.id === replyToId) : undefined;

  useEffect(() => {
    if (activeId && !canAttachImages && stagedImagesRef.current.length) disposeStagedImages(activeId, true);
  }, [activeId, canAttachImages]);

  function openConversation(id: string) {
    if (inboxLock.current || deleteChatLock.current) return;
    suppressedReads.current.delete(id);
    setWorkspaceView("conversations");
    setMobileThreadOpen(true);
    setDetailsOpen(false);
    if (id === activeId) return;
    if (activeId) disposeStagedImages(activeId, true);
    messageRevision.current += 1;
    activeThread.current = id;
    setMessages([]); setNextCursor(null); setOlderLoading(false); setHistoryError(""); setHistoryExpanded(false); setMessageDialog(null);
    setMessagesLoading(true);
    setMessagesError("");
    setError("");
    setActiveId(id);
    setDetailsOpen(false);
    setMessageSearchOpen(false);
    setMessageSearchDraft("");
    setMessageQuery("");
    setConversationAction(null);
    setAnonymousConfirmation(null);
    setActionNotice("");
    setConversationSummary("");
    setReactionTarget(null);
    setDeleteChat(null); setDeleteChatError("");
    setMissingConversation(false);
  }

  function backToConversations() {
    const previousRow = conversationButtons.current.get(activeId);
    disposeStagedImages(activeId, true);
    setDetailsOpen(false);
    setMobileThreadOpen(false);
    setActiveId("");
    requestAnimationFrame(() => previousRow?.focus());
  }

  async function confirmDeleteChat() {
    if (!deleteChat || deleteChatLock.current || sending || messageActionBusy || inboxLock.current) return;
    const target = deleteChat;
    deleteChatLock.current = true; setDeletingChat(true); setDeleteChatError("");
    conversationRevision.current += 1; messageRevision.current += 1;
    try {
      const result = await apiRequest<{ deleted: boolean }>(`/api/conversations/${encodeURIComponent(target.id)}`, { method: "DELETE", body: JSON.stringify({ clientMutationId: target.clientMutationId }) });
      if (result.deleted !== true) throw new Error("The chat was not confirmed deleted. Please try again.");
      dispatchMessagesChanged();
      dismissedThreads.current.add(target.id);
      if (reopenedEmptyThread.current?.id === target.id) reopenedEmptyThread.current = null;
      pendingMessageMutations.current.delete(target.id);
      setDrafts((current) => { const next = { ...current }; delete next[target.id]; return next; });
      setReplyDrafts((current) => { const next = { ...current }; delete next[target.id]; return next; });
      setConversations((items) => items.filter((item) => item.id !== target.id));
      if (activeThread.current === target.id) {
        stopTyping(); disposeStagedImages(target.id, true);
        activeThread.current = "";
        setActiveId(""); setMessages([]); setDetailsOpen(false); setMobileThreadOpen(false);
        setMessageDialog(null); setReactionTarget(null); setConversationSummary(""); setMissingConversation(false);
      }
      setDeleteChat(null); setInboxNotice("Chat deleted for you. Other participants keep their copy.");
      // Do not leave a deleted deep link in the address bar: refreshing should
      // return to the inbox, not explicitly reopen the now-empty conversation.
      window.history.replaceState(null, "", "/messages");
    } catch (requestError) {
      setDeleteChatError(requestError instanceof Error ? requestError.message : "The chat could not be deleted. Please try again.");
    } finally { conversationRevision.current += 1; messageRevision.current += 1; deleteChatLock.current = false; setDeletingChat(false); }
  }

  async function updateInbox(patch: Partial<InboxState>) {
    if (!activeId || inboxLock.current) return;
    const conversationId = activeId;
    inboxLock.current = true; setInboxBusy(true); setInboxNotice("");
    conversationRevision.current += 1;
    if (patch.markedUnread) suppressedReads.current.add(conversationId);
    try {
      if (patch.markedUnread) await pendingReads.current.get(conversationId);
      const result = await apiRequest<{ inbox: InboxState }>(`/api/conversations/${encodeURIComponent(conversationId)}/inbox`, { method: "PATCH", body: JSON.stringify(patch) });
      if (!result.inbox || typeof result.inbox.starred !== "boolean" || typeof result.inbox.archived !== "boolean" || typeof result.inbox.markedUnread !== "boolean" || !["FOCUSED", "OTHER"].includes(result.inbox.folder)) throw new Error("Your inbox change was not confirmed. Try again.");
      dispatchMessagesChanged();
      setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, inbox: result.inbox, unread: patch.markedUnread ? 1 : item.unread } : item));
      setInboxNotice(patch.markedUnread ? "Marked unread for you." : patch.archived !== undefined ? patch.archived ? "Conversation archived. Find it in Archived." : "Conversation returned to your inbox." : patch.folder ? `Moved to ${patch.folder === "OTHER" ? "Other" : "Focused"}.` : patch.starred ? "Conversation starred." : "Star removed.");
      if (patch.markedUnread || patch.archived !== undefined || patch.folder) {
        if (activeThread.current === conversationId) { activeThread.current = ""; backToConversations(); }
      }
    } catch (requestError) {
      suppressedReads.current.delete(conversationId);
      setInboxNotice(requestError instanceof Error ? requestError.message : "Your inbox could not be updated. Try again.");
    } finally { conversationRevision.current += 1; inboxLock.current = false; setInboxBusy(false); }
  }

  useEffect(() => { reactionTargetRef.current = reactionTarget; }, [reactionTarget]);

  function openReactionPicker(messageId: string, anchor: HTMLButtonElement) {
    if (reactionLock.current || !canWriteConversation) return;
    reactionAnchorRef.current = anchor;
    setReactionError("");
    const next = reactionTargetRef.current === messageId ? null : messageId;
    reactionTargetRef.current = next;
    setReactionTarget(next);
  }

  const closeReactionPicker = useCallback((restoreFocus: boolean) => {
    reactionTargetRef.current = null;
    setReactionTarget(null);
    const anchor = reactionAnchorRef.current;
    if (restoreFocus && anchor?.isConnected) {
      if (!anchor.disabled) anchor.focus({ preventScroll: true });
      else requestAnimationFrame(() => { if (anchor.isConnected && !anchor.disabled) anchor.focus({ preventScroll: true }); });
    }
  }, []);

  async function react(message: ChatMessage, emoji: string) {
    if (reactionLock.current || !canWriteConversation) return;
    const conversationId = activeId;
    const pickerOpen = reactionTarget === message.id;
    reactionLock.current = true;
    setReactionBusy(true); setReactionError(""); setError("");
    try {
      const mine = message.reactions?.some((item) => item.emoji === emoji && item.mine);
      await apiRequest(`/api/messages/${encodeURIComponent(message.id)}/reactions`, { method: mine ? "DELETE" : "POST", body: JSON.stringify({ emoji }) });
      if (activeThread.current === conversationId) { if (pickerOpen && reactionTargetRef.current === message.id) closeReactionPicker(true); setMessageRefresh((value) => value + 1); }
    } catch (requestError) {
      if (activeThread.current === conversationId) {
        const message = requestError instanceof Error ? requestError.message : "Your reaction could not be saved.";
        if (pickerOpen && reactionTargetRef.current) setReactionError(message); else setError(message);
      }
    } finally { reactionLock.current = false; setReactionBusy(false); }
  }

  function markAnonymousTerminal(error: unknown, conversationId: string): boolean {
    if (!(error instanceof NexusApiError) || ![403, 404, 409].includes(error.status)) return false;
    const conversation = conversations.find((item) => item.id === conversationId);
    if (!conversation?.anonymousOrigin) return false;
    // A send can fail while an older inbox poll is still in flight. Fence that
    // ACTIVE snapshot so it cannot undo this authoritative access rejection.
    conversationRevision.current += 1;
    setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, status: "ENDED" } : item));
    if (activeThread.current === conversationId) setActionNotice("This anonymous conversation is no longer active. Its history and safety actions remain available.");
    return true;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    const readyImages = stagedImages.filter((image): image is StagedImage & { id: string } => image.state === "ready" && Boolean(image.id));
    const attachments = readyImages.map((image) => ({ id: image.id, altText: image.altText.trim() }));
    if ((!body && attachments.length === 0) || readyImages.length !== stagedImages.length || !activeId || sending || !live || messagesLoading || messagesError || !canWriteConversation || (replyToId && !replyMessage)) return;
    stopTyping();
    const conversationId = activeId; const submittedDraft = draft;
    const signature = JSON.stringify({ body, attachments, replyToId });
    const pending = pendingMessageMutations.current.get(conversationId);
    const clientMutationId = pending?.signature === signature ? pending.id : crypto.randomUUID();
    pendingMessageMutations.current.set(conversationId, { signature, id: clientMutationId });
    setSending(true);
    setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(activeId)}/messages`, { method: "POST", body: JSON.stringify({ body, clientMutationId, attachments, replyToId }) });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
      const created = adaptConversationMessages({ messages: [root.message] }, currentUserId, Boolean(activeConversation?.anonymousOrigin), activeId)[0];
      if (!created) throw new Error("The server did not return the sent message.");
      if (activeThread.current === conversationId) {
        messageRevision.current += 1;
        if (!messageQuery || created.body.toLowerCase().includes(messageQuery.toLowerCase())) setMessages((current) => [...current.filter((message) => message.id !== created.id), created]);
        scrollAfterUpdate.current = "bottom";
        composerRef.current?.focus();
      }
      setDrafts((current) => current[conversationId] === submittedDraft ? { ...current, [conversationId]: "" } : current);
      setReplyDrafts((current) => current[conversationId] === replyToId ? { ...current, [conversationId]: "" } : current);
      disposeStagedImages(conversationId, false);
      if (pendingMessageMutations.current.get(conversationId)?.id === clientMutationId) pendingMessageMutations.current.delete(conversationId);
    } catch (requestError: unknown) {
      if (activeThread.current === conversationId) {
        markAnonymousTerminal(requestError, conversationId);
        setError(requestError instanceof NexusApiError ? requestError.message : "Your message could not be sent.");
      }
    } finally {
      setSending(false);
    }
  }

  async function loadOlderMessages() {
    if (!activeId || !nextCursor || olderLoading) return;
    const conversationId = activeId; const scope = historyScope.current;
    const revision = ++messageRevision.current;
    setOlderLoading(true); setHistoryError("");
    const params = new URLSearchParams({ limit: "60" });
    if (messageQuery) params.set("q", messageQuery);
    params.set("cursor", nextCursor);
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/messages?${params}`);
      if (scope !== historyScope.current || conversationId !== activeThread.current || revision !== messageRevision.current) return;
      const cutoff = pageHistoryCutoff(payload);
      if (cutoff !== historyCutoff.current) {
        historyCutoff.current = cutoff; historyDepth.current = 1;
        setMessages([]); setConversationSummary(""); setMessageDialog(null); setReactionTarget(null);
        setReplyDrafts((current) => { const next = { ...current }; delete next[conversationId]; return next; });
        setMessageRefresh((value) => value + 1);
        return;
      }
      const older = adaptConversationMessages(payload, currentUserId, Boolean(activeConversation?.anonymousOrigin), conversationId);
      acknowledgeDelivery(conversationId, older);
      const stream = streamRef.current;
      if (stream) scrollAfterUpdate.current = { top: stream.scrollTop, height: stream.scrollHeight };
      setMessages((current) => [...new Map([...older, ...current].map((message) => [message.id, message])).values()]);
      setNextCursor(pageCursor(payload)); historyDepth.current += 1;
      setHistoryExpanded(true);
      messageRevision.current += 1;
    } catch (requestError) {
      if (scope === historyScope.current && conversationId === activeThread.current) setHistoryError(requestError instanceof NexusApiError ? requestError.message : "Older messages could not be loaded. Try again.");
    } finally { if (scope === historyScope.current && conversationId === activeThread.current) setOlderLoading(false); }
  }

  function openMessageAction(mode: "edit" | "delete", message: ChatMessage) {
    if (!message.mine || !["TEXT", "IMAGE", "FILE"].includes(message.type)) return;
    setMessageDialog({ mode, message, conversationId: activeId }); setEditedBody(message.body); setMessageActionError("");
  }

  async function copyMessageText(message: ChatMessage) {
    const conversationId = activeId;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable. Select the message text to copy it.");
      await navigator.clipboard.writeText(message.body);
      if (activeThread.current === conversationId) setActionNotice("Message text copied.");
    } catch {
      if (activeThread.current === conversationId) setActionNotice("Clipboard access is unavailable. Select the message text to copy it.");
    }
  }

  function messageMenuItems(message: ChatMessage): MessageMenuItem[] {
    const items: MessageMenuItem[] = [];
    if (canWriteConversation) items.push({ label: "Reply to message", icon: <Reply size={16} aria-hidden="true" />, onSelect: () => { setReplyDrafts((current) => ({ ...current, [activeId]: message.id })); composerRef.current?.focus(); } });
    if (message.body) items.push({ label: "Copy message text", icon: <Copy size={16} aria-hidden="true" />, onSelect: () => void copyMessageText(message) });
    if (canWriteConversation && message.mine && ["TEXT", "IMAGE", "FILE"].includes(message.type)) {
      items.push({ label: "Edit message", icon: <Pencil size={16} aria-hidden="true" />, onSelect: () => openMessageAction("edit", message) });
      items.push({ label: "Delete message", icon: <Trash2 size={16} aria-hidden="true" />, danger: true, onSelect: () => openMessageAction("delete", message) });
    }
    if (!message.mine) items.push({ label: "Report message", icon: <Flag size={16} aria-hidden="true" />, danger: true, href: `/report?message=${encodeURIComponent(message.id)}` });
    return items;
  }

  async function saveMessageAction(event: FormEvent) {
    event.preventDefault();
    if (!messageDialog || messageActionBusy || messageDialog.conversationId !== activeId) return;
    const target = messageDialog;
    if (target.mode === "edit" && !editedBody.trim() && target.message.attachments.length === 0) return;
    setMessageActionBusy(true); setMessageActionError(""); messageRevision.current += 1;
    try {
      const payload = await apiRequest<{ message?: unknown }>(`/api/messages/${encodeURIComponent(target.message.id)}`, target.mode === "delete" ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify({ body: editedBody.trim() }) });
      if (activeThread.current !== target.conversationId) return;
      const updated = target.mode === "edit" ? adaptConversationMessages({ messages: [payload.message] }, currentUserId, Boolean(activeConversation?.anonymousOrigin), target.conversationId)[0] : null;
      if (target.mode === "edit" && !updated) throw new Error("The server did not return the updated message.");
      setMessages((current) => target.mode === "delete" ? current.filter((message) => message.id !== target.message.id) : current.flatMap((message) => message.id !== target.message.id ? [message] : updated && (!messageQuery || updated.body.toLowerCase().includes(messageQuery.toLowerCase())) ? [updated] : []));
      setMessageDialog(null); setActionNotice(target.mode === "delete" ? "Message deleted." : "Message updated.");
      setMessageRefresh((value) => value + 1);
    } catch (requestError) {
      if (activeThread.current === target.conversationId) setMessageActionError(requestError instanceof Error ? requestError.message : "This message could not be changed.");
    } finally { messageRevision.current += 1; setMessageActionBusy(false); }
  }

  async function muteConversation() {
    if (!activeId || conversationAction !== null) return;
    const conversationId = activeId;
    const nextMuted = !muted;
    conversationRevision.current += 1;
    setConversationAction("mute"); setActionNotice(""); setError("");
    try {
      await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/mute`, nextMuted ? { method: "POST", body: JSON.stringify({ mutedUntil: null }) } : { method: "DELETE" });
      dispatchMessagesChanged();
      setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, muted: nextMuted } : item));
      setActionNotice(nextMuted ? "Unread message alerts are muted. Messages still arrive in this conversation." : "Unread message alerts are enabled for this conversation.");
    } catch (requestError: unknown) { setError(requestError instanceof NexusApiError ? requestError.message : "The conversation notification preference could not be changed."); }
    finally { conversationRevision.current += 1; setConversationAction(null); }
  }

  async function revealIdentity() {
    if (!activeId || !canRevealIdentity || conversationActionLock.current) return;
    const conversationId = activeId;
    conversationActionLock.current = true;
    conversationRevision.current += 1;
    setConversationAction("reveal"); setActionNotice(""); setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/reveal`, { method: "POST" });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
      if (root.consented !== true || typeof root.revealed !== "boolean") throw new Error("The server returned an unexpected response. Your reveal choice was not confirmed.");
      setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, revealConsented: true } : item));
      if (activeThread.current === conversationId) setActionNotice(root.revealed === true ? "Both people agreed. Refreshing the authorized identity…" : "Your reveal choice is recorded. Identity stays hidden until both people agree.");
      if (root.revealed === true) { anonymousTruthRevision.current += 1; setListRefresh((value) => value + 1); }
    } catch (requestError: unknown) {
      markAnonymousTerminal(requestError, conversationId);
      if (activeThread.current === conversationId) setError(anonymousActionError(requestError, "Your reveal choice could not be recorded."));
    }
    finally { conversationRevision.current += 1; conversationActionLock.current = false; setConversationAction(null); }
  }

  async function endAnonymous() {
    if (!activeId || !anonymousOrigin || conversationActionLock.current) return;
    const conversationId = activeId;
    conversationActionLock.current = true;
    conversationRevision.current += 1;
    setConversationAction("end"); setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/end`, { method: "POST" });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      if (root?.ended !== true) throw new Error("The server returned an unexpected response. The conversation was not marked as ended.");
      setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, status: "ENDED" } : item));
      if (activeThread.current === conversationId) { setAnonymousConfirmation(null); setActionNotice("This anonymous conversation has ended. Its history and safety actions remain available."); }
    } catch (requestError: unknown) { if (activeThread.current === conversationId) setError(anonymousActionError(requestError, "This anonymous conversation could not be ended.")); }
    finally { conversationRevision.current += 1; conversationActionLock.current = false; setConversationAction(null); }
  }

  async function blockAnonymous() {
    if (!activeId || !anonymousOrigin || conversationActionLock.current) return;
    const conversationId = activeId;
    conversationActionLock.current = true;
    conversationRevision.current += 1;
    setConversationAction("block"); setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(conversationId)}/block`, { method: "POST", body: JSON.stringify({ reason: "Blocked from anonymous conversation safety controls" }) });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      if (root?.blocked !== true) throw new Error("The server returned an unexpected response. The participant was not marked as blocked.");
      setConversations((items) => items.map((item) => item.id === conversationId ? { ...item, status: "ENDED" } : item));
      if (activeThread.current === conversationId) { setAnonymousConfirmation(null); setActionNotice("This anonymous participant is blocked. The conversation is ended and remains available for safety review."); }
    } catch (requestError: unknown) { if (activeThread.current === conversationId) setError(anonymousActionError(requestError, "This anonymous participant could not be blocked.")); }
    finally { conversationRevision.current += 1; conversationActionLock.current = false; setConversationAction(null); }
  }

  async function summarizeConversation() {
    if (!activeId) return;
    setConversationAction("summary"); setError("");
    try {
      const payload = await apiRequest<unknown>(`/api/conversations/${encodeURIComponent(activeId)}/summary`, { method: "POST" });
      const root = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : null;
      const summary = root && typeof root.summary === "object" && root.summary !== null ? root.summary as Record<string, unknown> : null;
      if (!summary || typeof summary.summary !== "string") throw new Error("Invalid summary");
      setConversationSummary(summary.summary);
    } catch (requestError: unknown) { setError(requestError instanceof NexusApiError ? requestError.message : "This conversation could not be summarized."); }
    finally { setConversationAction(null); }
  }

  if (loading) return <div className="card"><LoadingState label="Loading your live conversations…" /></div>;
  if (loadError) return <div className="card"><EmptyState title="Messages are temporarily unavailable." description={loadError} action={sessionExpired ? <Link href="/login?next=/messages" className="button button-primary">Sign in</Link> : <Button onClick={() => { setLoadError(""); setLoading(true); setListRefresh((value) => value + 1); }}>Try again</Button>} /></div>;

  return (
    <div className={`messages-page ${styles.workspace}${conversations.length ? " has-conversations" : ""}${showDetails ? " details-open" : ""}${activeConversation ? " has-conversation" : ""}${mobileThreadOpen ? " thread-open" : ""}${workspaceView === "requests" ? " request-view" : ""}`}>
      <h1 className="sr-only">Messages</h1>
      <aside className="conversation-list" aria-label="Conversations">
        <header><div><h2>Messages</h2></div><button type="button" className="inbox-connections" aria-label="New message" title="New message" onClick={() => setNewMessageOpen(true)}><SquarePen size={19} aria-hidden="true" /></button></header>
        <div className="message-workspace-tabs" role="group" aria-label="Messages views"><button type="button" aria-pressed={workspaceView === "conversations"} onClick={() => { setWorkspaceView("conversations"); setMobileThreadOpen(false); }}>Conversations</button><button type="button" aria-pressed={workspaceView === "requests"} onClick={() => { setWorkspaceView("requests"); setDetailsOpen(false); }}>Anonymous requests{anonymousIntroductions.some((item) => item.direction === "RECEIVED" && item.status === "PENDING") ? <i aria-label="Pending anonymous requests" /> : null}</button></div>
        {workspaceView === "conversations" ? <>
          <label className="conversation-search"><Search size={16} aria-hidden="true" /><input aria-label="Search conversations" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search conversations" />{search ? <button type="button" aria-label="Clear conversation search" onClick={() => setSearch("")}><X size={15} aria-hidden="true" /></button> : null}</label>
          <div className="inbox-controls">
          <div className="inbox-folders" role="group" aria-label="Inbox folders">{(["FOCUSED", "OTHER"] as const).map((folder) => <button key={folder} type="button" aria-pressed={inboxFilter === "all" && inboxFolder === folder} onClick={() => { setInboxFolder(folder); setInboxFilter("all"); }}>{folder === "FOCUSED" ? "Focused" : "Other"}{conversations.some((item) => item.unread && !item.inbox?.archived && (item.inbox?.folder ?? "FOCUSED") === folder) ? <span aria-label="Unread messages"> •</span> : null}</button>)}</div>
          <div className="inbox-filter-row"><label><span className="sr-only">Filter conversations</span><select aria-label="Filter conversations" value={inboxFilter} onChange={(event) => setInboxFilter(event.target.value as typeof inboxFilter)}><option value="all">All messages</option><option value="unread">Unread</option><option value="starred">Starred</option><option value="archived">Archived</option><option value="drafts">Drafts this session</option></select></label><small className="sr-only">{filtered.length} {filtered.length === 1 ? "conversation" : "conversations"}</small></div>
          </div>
          {inboxNotice ? <p className="inbox-notice" role="status">{inboxNotice}</p> : null}
          <div className="conversation-items">{filtered.length ? filtered.map((conversation) => (
            <button key={conversation.id} ref={(element) => { if (element) conversationButtons.current.set(conversation.id, element); else conversationButtons.current.delete(conversation.id); }} type="button" className={activeId === conversation.id ? "active" : ""} aria-current={activeId === conversation.id ? "true" : undefined} onClick={() => openConversation(conversation.id)}>
              <ConversationAvatar conversation={conversation} />
              <span><strong>{conversation.name}</strong><p>{drafts[conversation.id]?.trim() ? <><span className="inbox-draft">Draft: </span>{drafts[conversation.id]}</> : conversation.preview}</p></span>
              <small>{conversation.time}<span className="inbox-item-flags">{conversation.inbox?.starred ? <Star size={12} fill="currentColor" aria-label="Starred" /> : null}{conversation.muted ? <BellOff size={12} aria-label="Muted" /> : null}</span></small>{conversation.unread ? <i aria-label="Unread conversation">{conversation.unread}</i> : null}
            </button>
          )) : search ? <p className="section-empty-copy" role="status">No conversations match “{search}”.</p> : conversations.length ? <div className="inbox-empty"><Mail size={22} aria-hidden="true" /><p>{inboxFilter === "unread" ? "You're all caught up." : inboxFilter === "drafts" ? "Your unsent messages from this session will appear here." : "No conversations in this view yet."}</p><button className="text-link" type="button" onClick={() => { setInboxFolder("FOCUSED"); setInboxFilter("all"); }}>Back to Focused</button></div> : <div className="inbox-empty"><ShieldCheck size={22} aria-hidden="true" /><p>Your conversations will appear here after a connection is accepted.</p><Link href="/connections" className="text-link">Find a connection</Link></div>}</div>
        </> : <p className="anonymous-request-nav-copy">Review bounded requests without exposing either person’s identity.</p>}
      </aside>
      <NewConversationDialog open={newMessageOpen} onClose={() => setNewMessageOpen(false)} conversations={conversations} onSelect={(id) => { const selected = conversations.find((item) => item.id === id); setInboxFolder(selected?.inbox?.folder ?? "FOCUSED"); setInboxFilter(selected?.inbox?.archived ? "archived" : "all"); setSearch(""); openConversation(id); }} />
      {deleteChat ? <ResourceDialog title="Delete chat?" description={`Delete your chat with ${deleteChat.name}?`} busy={deletingChat} onClose={() => { if (!deleteChatLock.current) setDeleteChat(null); }}><div className="resource-form"><p>This removes the chat and its existing messages from your inbox. Other participants keep their copy.</p><p>New messages can reopen the conversation, but your cleared history will not return. This cannot be undone from your inbox.</p>{deleteChatError ? <p role="alert" className="form-notice error">{deleteChatError}</p> : null}<footer><Button type="button" variant="quiet" disabled={deletingChat} onClick={() => setDeleteChat(null)}>Keep chat</Button><Button type="button" variant="danger" disabled={deletingChat || sending || messageActionBusy} onClick={() => void confirmDeleteChat()}>{deletingChat ? "Deleting…" : "Delete chat for me"}</Button></footer></div></ResourceDialog> : null}

      {workspaceView === "requests" ? <section className="anonymous-requests-panel"><AnonymousRequestsPanel introductions={anonymousIntroductions} loading={anonymousRequestsLoading} error={anonymousRequestsError} revision={anonymousRequestRevision} initialRequestId={initialAnonymousIntroductionId} onRetry={() => { anonymousTruthRevision.current += 1; setAnonymousRequestsLoading(true); setAnonymousRequestsError(""); setAnonymousRequestRefresh((value) => value + 1); }} onResolve={(id, next) => { anonymousTruthRevision.current += 1; setAnonymousIntroductions((items) => next ? items.map((item) => item.id === id ? next : item) : items.filter((item) => item.id !== id)); setAnonymousRequestRevision((value) => value + 1); if (next?.conversationId) setWorkspaceView("conversations"); }} /></section> : activeConversation ? (
        <section className="chat-panel" aria-label="Conversation">
          <header className="chat-header">
            <button className="chat-back" type="button" onClick={backToConversations} aria-label="Back to conversations"><ArrowLeft size={18} aria-hidden="true" /></button>
            <ConversationAvatar conversation={activeConversation} size="sm" />
            <div><h2 ref={chatHeadingRef} tabIndex={-1}>{activeConversation.name}</h2><span>{peerOnline ? "Online now" : anonymousOrigin ? identityHidden ? "Anonymous first contact" : activeConversation.headline ?? "Identity mutually revealed" : activeConversation.headline ?? (activeConversation.kind === "GROUP" ? "Group conversation" : "Your connection")}</span></div>
            <div className="chat-actions">
              <button className="chat-secondary-action" type="button" onClick={() => setMessageSearchOpen(true)} aria-label="Search this conversation" aria-expanded={messageSearchOpen}><Search size={18} aria-hidden="true" /></button>
              <button className="chat-secondary-action" ref={detailsTriggerRef} type="button" onClick={() => { detailsReturnFocus.current = detailsTriggerRef.current; setDetailsOpen((value) => !value); }} aria-label="Conversation details" aria-expanded={showDetails} aria-controls={showDetails ? "conversation-details-panel" : undefined}><Info size={18} aria-hidden="true" /></button>
              <MessageActionMenu key={activeId} label="More conversation actions" conversation triggerRef={conversationMenuRef} items={[
                { label: "Search this conversation", icon: <Search size={16} aria-hidden="true" />, onSelect: () => setMessageSearchOpen(true) },
                { label: "Conversation details", icon: <Info size={16} aria-hidden="true" />, onSelect: () => { detailsReturnFocus.current = conversationMenuRef.current; setDetailsOpen(true); } },
                { label: activeConversation.inbox?.archived ? "Move to inbox" : "Archive conversation", icon: <Archive size={16} aria-hidden="true" />, disabled: inboxBusy, onSelect: () => void updateInbox({ archived: !activeConversation.inbox?.archived }) },
                { label: "Mark unread", icon: <Mail size={16} aria-hidden="true" />, disabled: inboxBusy, onSelect: () => void updateInbox({ markedUnread: true }) },
                { label: `Move to ${activeConversation.inbox?.folder === "OTHER" ? "Focused" : "Other"}`, icon: <MoveRight size={16} aria-hidden="true" />, disabled: inboxBusy, onSelect: () => void updateInbox({ folder: activeConversation.inbox?.folder === "OTHER" ? "FOCUSED" : "OTHER" }) },
                { label: muted ? "Unmute conversation" : "Mute conversation", icon: <BellOff size={16} aria-hidden="true" />, disabled: conversationAction !== null, onSelect: () => void muteConversation() },
                { label: "Delete chat", icon: <Trash2 size={16} aria-hidden="true" />, danger: true, disabled: sending || messageActionBusy || inboxBusy || conversationAction !== null, onSelect: () => { setDeleteChat({ id: activeConversation.id, name: activeConversation.name, clientMutationId: crypto.randomUUID() }); setDeleteChatError(""); } },
              ]} />
              <button className="chat-star-button" type="button" disabled={inboxBusy} aria-pressed={activeConversation.inbox?.starred ?? false} aria-label={activeConversation.inbox?.starred ? "Unstar conversation" : "Star conversation"} title={activeConversation.inbox?.starred ? "Unstar conversation" : "Star conversation"} onClick={() => void updateInbox({ starred: !activeConversation.inbox?.starred })}><Star size={20} aria-hidden="true" fill={activeConversation.inbox?.starred ? "currentColor" : "none"} /></button>
            </div>
          </header>
          <div className="chat-top">
          {anonymousOrigin ? <div className="anonymous-controls"><ShieldCheck size={16} /><p><strong>{identityHidden ? "Identity stays private until both people agree." : "Identity was revealed by mutual consent."}</strong>{activeConversation.expiresAt ? ` This conversation expires ${new Date(activeConversation.expiresAt).toLocaleString()}.` : ""}</p>{identityHidden && !anonymousTerminal ? <Button size="sm" variant="secondary" onClick={revealIdentity} disabled={activeConversation.revealConsented || conversationAction !== null || !canRevealIdentity} aria-label="Reveal identity">{activeConversation.revealConsented ? "Reveal requested" : conversationAction === "reveal" ? "Recording…" : "Reveal identity"}</Button> : null}<Button size="sm" variant="quiet" onClick={() => setAnonymousConfirmation("end")} disabled={conversationAction !== null || anonymousTerminal} aria-label="End conversation">End conversation</Button><Link className="button button-quiet button-sm" aria-label="Report anonymous conversation" href={`/report?conversation=${encodeURIComponent(activeConversation.id)}`}><Flag size={14} /> Report</Link><Button size="sm" variant="danger" onClick={() => setAnonymousConfirmation("block")} disabled={conversationAction !== null} aria-label="Block anonymous participant">{conversationAction === "block" ? "Blocking…" : <><Ban size={14} /> Block</>}</Button></div> : null}
          {anonymousReadOnlyReason ? <div id="anonymous-read-only" className="conversation-notice" role="status">{anonymousReadOnlyReason}</div> : null}
          {messageSearchOpen ? <form className="message-search-bar" onSubmit={(event) => { event.preventDefault(); messageRevision.current += 1; setMessagesLoading(true); setMessagesError(""); setMessageQuery(messageSearchDraft.trim()); setMessageRefresh((value) => value + 1); }}><Search size={15} aria-hidden="true" /><input ref={messageSearchRef} autoFocus aria-label="Search this conversation" value={messageSearchDraft} onChange={(event) => setMessageSearchDraft(event.target.value)} placeholder="Search this conversation" /><button type="submit">Search</button><button type="button" onClick={() => { setMessageSearchOpen(false); setMessageSearchDraft(""); if (messageQuery) { setMessagesLoading(true); setMessagesError(""); } setMessageQuery(""); }} aria-label="Close message search"><X size={16} aria-hidden="true" /></button></form> : null}
          {actionNotice ? <div className="conversation-notice" role="status">{actionNotice}</div> : null}
          {syncError ? <div className="conversation-notice" role="status">{syncError}</div> : null}
          </div>
          <div className="chat-scroll-region">
          <div ref={streamRef} className="message-stream" role="log" aria-label="Message history" aria-live="polite" aria-relevant="additions text" tabIndex={0}>
            {activeConversation.sharedContext ? <details className="introduction-context" key={activeId}><summary><Sparkles size={14} aria-hidden="true" /><span>{anonymousOrigin ? "Shared context" : "Why you connected"}</span><ChevronDown size={14} aria-hidden="true" /></summary><p>{activeConversation.sharedContext}</p></details> : null}
            {!messagesLoading && !messagesError ? <div className="message-history-state"><div className="message-history-controls">{nextCursor ? <Button size="sm" variant="secondary" disabled={olderLoading} onClick={() => void loadOlderMessages()}>{olderLoading ? "Loading older messages…" : "Load older messages"}</Button> : messages.length ? <small>Beginning of this conversation{messageQuery ? " search" : ""}</small> : null}{historyExpanded ? <Button size="sm" variant="quiet" disabled={olderLoading} onClick={() => { setMessageRefresh((value) => value + 1); }}>Refresh history</Button> : null}</div>{historyExpanded ? <small>Latest messages update automatically. Refresh history to check earlier edits.</small> : null}{historyError ? <p className="inline-error" role="alert">{historyError}</p> : null}</div> : null}
            {messagesLoading ? <LoadingState label="Loading this conversation…" /> : messagesError ? <EmptyState title="This conversation is temporarily unavailable." description={messagesError} action={<Button onClick={() => { setMessagesLoading(true); setMessagesError(""); setMessageRefresh((value) => value + 1); }}>Try again</Button>} /> : messages.length ? messages.map((message, index) => {
              const date = message.createdAt ? new Date(message.createdAt).toLocaleDateString("en", { month: "long", day: "numeric", year: "numeric" }) : "";
              const previousCreatedAt = messages[index - 1]?.createdAt;
              const previousDate = previousCreatedAt ? new Date(previousCreatedAt).toLocaleDateString("en", { month: "long", day: "numeric", year: "numeric" }) : "";
              const quoted = message.replyToId ? messages.find((item) => item.id === message.replyToId) : undefined;
              const avatar = identityHidden ? null : message.mine ? viewerAvatar : message.avatarUrl ?? (activeConversation.kind === "DIRECT" ? activeConversation.avatarUrl : null);
              const senderName = message.mine && viewerName && !identityHidden ? viewerName : message.sender;
              const menuItems = messageMenuItems(message);
              return <Fragment key={message.id}>
                {date && date !== previousDate ? <div className="message-date"><span>{date}</span></div> : null}
                {["SYSTEM", "INTRODUCTION"].includes(message.type) ? <div className="system-message"><span><Sparkles size={13} /></span><p>{message.body}</p></div> : <div className={`message-row${message.mine ? " mine" : ""}`} data-message-id={message.id}>
                  <Avatar initials={identityHidden ? "K" : senderName.split(" ").map((part) => part[0]).join("").slice(0, 2)} name={senderName} src={avatar ?? undefined} size="sm" />
                  <div className="message-content">
                    <div className="message-byline"><strong>{senderName}</strong><span aria-hidden="true">·</span><time dateTime={message.createdAt || undefined}>{message.time}</time></div>
                    {message.replyToId ? <blockquote className="message-reply-context"><strong>{quoted?.sender ?? "Earlier message"}</strong><p>{quoted ? quoted.body || "Shared attachment" : "Not in the loaded history, or no longer available."}</p></blockquote> : null}
                    {message.attachments.length ? <div className="message-private-images">{message.attachments.map((attachment) => <PrivateMessageMedia key={attachment.id} attachment={attachment} />)}</div> : null}
                    {message.body ? <span className="message-body">{message.body}{message.edited ? <span className="message-edited"> (Edited)</span> : null}</span> : message.edited ? <span className="message-edited">(Edited)</span> : null}
                    {message.reactions?.length ? <div className="message-reactions" aria-label="Message reactions">{message.reactions.map((reaction) => <button key={reaction.emoji} type="button" aria-pressed={reaction.mine} aria-label={`${reaction.mine ? "Remove" : "Add"} ${messageReactionChoices.find((choice) => choice.emoji === reaction.emoji)?.label ?? reaction.emoji} reaction (${reaction.count})`} disabled={reactionBusy || !canWriteConversation} onClick={() => void react(message, reaction.emoji)}><span aria-hidden="true">{reaction.emoji}</span><span>{reaction.count}</span></button>)}{canWriteConversation ? <button type="button" className="message-quick-react" aria-label="React to message" title="React to message" aria-haspopup="dialog" aria-expanded={reactionTarget === message.id} aria-controls={reactionTarget === message.id ? reactionPickerId : undefined} disabled={reactionBusy} onClick={(event) => openReactionPicker(message.id, event.currentTarget)}><SmilePlus size={17} aria-hidden="true" /></button> : null}</div> : null}
                    {menuItems.length || canWriteConversation ? <div className="message-toolbar">
                      {canWriteConversation && !message.reactions?.length ? <button type="button" className="message-quick-react" aria-label="React to message" title="React to message" aria-haspopup="dialog" aria-expanded={reactionTarget === message.id} aria-controls={reactionTarget === message.id ? reactionPickerId : undefined} disabled={reactionBusy} onClick={(event) => openReactionPicker(message.id, event.currentTarget)}><SmilePlus size={17} aria-hidden="true" /></button> : null}
                      {menuItems.length ? <MessageActionMenu label="Message actions" items={menuItems} /> : null}
                    </div> : null}
                  </div>
                  <MessageReceipt message={message} conversation={activeConversation} />
                </div>}
              </Fragment>;
            }) : <EmptyState title={messageQuery ? "No messages match that search." : "Your first meaningful message starts here."} description={messageQuery ? "Try a different word or clear the conversation search." : "Use the context above to begin with a specific question, idea, or offer."} />}
          </div>
          {awayFromLatest && !messagesLoading && !messagesError ? <button type="button" className="chat-jump-latest" aria-label="Jump to latest" title="Jump to latest" onClick={jumpToLatest}><ArrowDown size={21} aria-hidden="true" />{newMessageCount > 0 ? <span className="chat-new-message-count" aria-live="polite">{newMessageCount} new {newMessageCount === 1 ? "message" : "messages"}</span> : null}</button> : null}
          </div>
          {messageDialog && messageDialog.conversationId === activeId ? <ResourceDialog title={messageDialog.mode === "edit" ? "Edit message" : "Delete message"} description={messageDialog.mode === "edit" ? "Update the caption. Other participants will see that it was edited." : "Delete this message from the conversation for everyone? Its private attachments will be revoked immediately."} onClose={() => setMessageDialog(null)} busy={messageActionBusy}><form className="resource-form" onSubmit={saveMessageAction}>{messageDialog.mode === "edit" ? <label><span>{messageDialog.message.attachments.length > 0 ? "Attachment caption" : "Message text"}</span><textarea aria-label="Message text" value={editedBody} onChange={(event) => setEditedBody(event.target.value)} maxLength={5000} rows={5} required={messageDialog.message.attachments.length === 0} /></label> : <p className="message-delete-preview">{messageDialog.message.body || "Attachment-only message"}</p>}{messageActionError ? <div className="form-notice error" role="alert">{messageActionError}</div> : null}<footer><Button type="button" variant="quiet" onClick={() => setMessageDialog(null)} disabled={messageActionBusy}>{messageDialog.mode === "delete" ? "Keep message" : "Cancel"}</Button><Button type="submit" variant={messageDialog.mode === "delete" ? "danger" : "primary"} disabled={messageActionBusy || (messageDialog.mode === "edit" && messageDialog.message.attachments.length === 0 && !editedBody.trim())}>{messageActionBusy ? "Saving…" : messageDialog.mode === "delete" ? "Delete message" : "Save changes"}</Button></footer></form></ResourceDialog> : null}
          {anonymousConfirmation ? <ResourceDialog title={anonymousConfirmation === "end" ? "End anonymous conversation?" : "Block anonymous participant?"} description={anonymousConfirmation === "end" ? "This ends the bounded conversation for both people. It cannot be reopened." : "This blocks the anonymous participant, ends the conversation, and prevents this pair from being matched again."} onClose={() => { if (!conversationActionLock.current) setAnonymousConfirmation(null); }} busy={conversationAction === anonymousConfirmation}><div className="resource-form"><p>{anonymousConfirmation === "end" ? "The message history remains available for safety review." : "Reporting is separate and remains available before or after blocking."}</p>{error ? <div className="form-notice error" role="alert">{error}</div> : null}<footer><Button variant="quiet" onClick={() => setAnonymousConfirmation(null)} disabled={conversationAction !== null}>Cancel</Button><Button variant={anonymousConfirmation === "end" ? "primary" : "danger"} onClick={() => void (anonymousConfirmation === "end" ? endAnonymous() : blockAnonymous())} disabled={conversationAction !== null} aria-label={anonymousConfirmation === "end" ? "Confirm end conversation" : "Confirm block participant"}>{conversationAction ? "Updating…" : anonymousConfirmation === "end" ? "End conversation" : "Block participant"}</Button></footer></div></ResourceDialog> : null}
          <form className="message-composer" onSubmit={send}>
            <div className="composer-extras">
            {replyToId ? <div className="reply-preview"><div><strong>Replying to {replyMessage?.sender ?? "an earlier message"}</strong><p>{replyMessage ? replyMessage.body || "Shared attachment" : "This message is not available. Cancel this reply or load its history."}</p></div><button type="button" aria-label="Cancel reply" onClick={() => setReplyDrafts((current) => ({ ...current, [activeId]: "" }))}><X size={16} /></button></div> : null}
            {error && !anonymousConfirmation ? <div className="composer-error" role="alert">{error}</div> : null}
            {engagement.typingIndicators.length ? <div className="typing-indicator" role="status" aria-live="polite">{engagement.typingIndicators.length === 1 ? `${engagement.typingIndicators[0]} is typing…` : `${engagement.typingIndicators.slice(0, 2).join(" and ")} are typing…`}</div> : null}
            {stagedImages.length ? <div className="staged-image-grid" aria-label="Attachments ready to send">{stagedImages.map((image) => <div className={`staged-image-card ${image.state}`} key={image.clientId}>
              {/* Blob and authenticated staged previews must not pass through /_next/image. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {image.file.type.startsWith("image/") ? <img src={image.previewUrl} alt={image.altText || `Preview of ${image.file.name}`} /> : <div className="staged-file-preview"><FileText size={22} aria-hidden="true" /><strong>{image.file.name}</strong><small>{attachmentSize(image.file.size)}</small></div>}
              <button className="staged-image-remove" type="button" aria-label={`Remove ${image.file.name}`} onClick={() => removeStagedImage(image)}><X size={14} /></button>
              <label><span>{image.file.type.startsWith("image/") ? "Image description" : "Attachment description"}</span><input aria-label={image.file.type.startsWith("image/") ? "Image description" : "Attachment description"} value={image.altText} maxLength={500} placeholder="Optional description" onChange={(event) => updateStagedImage(image.clientId, { altText: event.target.value })} /></label>
              {image.state === "uploading" ? <div className="staged-image-progress" role="status"><progress aria-label={`${image.file.name} upload progress`} max={100} value={image.progress} /><span>{image.progress}% uploaded</span></div> : null}
              {image.state === "error" ? <div className="staged-image-error" role="alert"><span>{image.error}</span><Button type="button" size="sm" variant="quiet" onClick={() => void beginImageUpload(image, activeId)}>Retry upload</Button></div> : null}
            </div>)}</div> : null}
            </div>
            <div className="message-composer-row">
              <textarea ref={composerRef} aria-label="Write a message" value={draft} onChange={(event) => setDraft(event.target.value)} onFocus={(event) => {
                // Native focus can leave a partially visible editor beneath the
                // bottom navigation. Only user focus in short, natural-flow
                // layouts may move the page; arriving messages never do.
                if (window.matchMedia?.("(max-height: 480px)").matches) event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
              }} onBlur={stopTyping} placeholder={`Message ${activeConversation.name}…`} rows={2} maxLength={5000} disabled={!canWriteConversation} aria-describedby={anonymousReadOnlyReason ? "anonymous-read-only" : undefined} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
              <div className="composer-toolbar">
              <label className={`message-image-picker${!canAttachImages || stagedImages.length >= 4 ? " disabled" : ""}`} title={identityHidden ? "Attachments are available after both people reveal identity." : "Add private attachments"}>
                <input ref={uploadInputRef} type="file" aria-label="Add private attachments" accept={MESSAGE_UPLOAD_ACCEPT} multiple disabled={!canAttachImages || stagedImages.length >= 4} onChange={(event) => { selectImages(event.target.files); event.target.value = ""; }} />
                <Paperclip size={18} aria-hidden="true" />
              </label>
              <EmojiPicker disabled={!canWriteConversation} onSelect={(emoji) => { setDraft((value) => value.length + emoji.length <= 5000 ? `${value}${emoji}` : value); requestAnimationFrame(() => composerRef.current?.focus()); }} />
              <Button type="submit" disabled={sending || stagedImages.some((image) => image.state !== "ready") || (!draft.trim() && !stagedImages.some((image) => image.state === "ready")) || messagesLoading || Boolean(messagesError) || !canWriteConversation || Boolean(replyToId && !replyMessage)} aria-label="Send message">{sending ? "Sending…" : "Send"}<Send size={15} aria-hidden="true" /></Button>
              </div>
            </div>
            {canWriteConversation ? <details key={activeId} className="composer-file-help">
              <summary aria-label="Attachment file limits"><span>{stagedImages.length}/4 files · Enter to send</span><span>File limits <ChevronDown size={12} aria-hidden="true" /></span></summary>
              <p>Up to 4 private attachments per message. JPEG, PNG, or WebP images: 8 MiB each. PDF: 10 MiB. MP3, OGG, WAV, or M4A audio: 15 MiB. MP4 or WebM video: 25 MiB. Shift + Enter adds a new line.</p>
            </details> : <small>This conversation is read-only.</small>}
          </form>
          {reactionTarget && canWriteConversation && conversationVisible && messages.some((message) => message.id === reactionTarget) ? <CompactReactionPicker key={reactionTarget} id={reactionPickerId} anchorRef={reactionAnchorRef} reactions={messages.find((message) => message.id === reactionTarget)?.reactions} busy={reactionBusy} error={reactionError} onClose={closeReactionPicker} onReact={(emoji) => { const target = messages.find((message) => message.id === reactionTarget); if (target) void react(target, emoji); }} /> : null}
        </section>
      ) : <section className="chat-panel"><EmptyState title={missingConversation ? "This conversation isn’t available." : "Your first meaningful conversation will appear here."} description={missingConversation ? "It may have ended, or you may no longer have access. Choose another conversation from the list." : "Connections become conversations only after both people choose to meet."} /></section>}

      {showDetails && activeConversation ? <aside id="conversation-details-panel" className="conversation-details" aria-label="Connection context"><header><strong>Connection context</strong><button ref={detailsCloseRef} type="button" onClick={() => setDetailsOpen(false)} aria-label="Close details"><X size={18} aria-hidden="true" /></button></header><div className="detail-person"><ConversationAvatar conversation={activeConversation} size="lg" /><strong>{activeConversation?.name}</strong><span>{anonymousOrigin ? identityHidden ? "Anonymous introduction" : activeConversation?.headline ?? "Identity revealed" : "Kinlume member"}</span>{activeConversation?.connectionId ? <Link className="button button-secondary" href="/connections">View connection</Link> : null}</div><div className="detail-block inbox-actions" role="group" aria-label="Organize conversation">
        <button type="button" disabled={inboxBusy} onClick={() => void updateInbox({ starred: !activeConversation.inbox?.starred })}><Star size={15} fill={activeConversation.inbox?.starred ? "currentColor" : "none"} />{activeConversation.inbox?.starred ? "Unstar conversation" : "Star conversation"}</button>
        <button type="button" disabled={inboxBusy} onClick={() => void updateInbox({ archived: !activeConversation.inbox?.archived })}><Archive size={15} />{activeConversation.inbox?.archived ? "Move to inbox" : "Archive conversation"}</button>
        <button type="button" disabled={inboxBusy} onClick={() => void updateInbox({ markedUnread: true })}><Mail size={15} />Mark unread</button>
        <button type="button" disabled={inboxBusy} onClick={() => void updateInbox({ folder: activeConversation.inbox?.folder === "OTHER" ? "FOCUSED" : "OTHER" })}><MoveRight size={15} />Move to {activeConversation.inbox?.folder === "OTHER" ? "Focused" : "Other"}</button>
        {inboxNotice ? <p role="status">{inboxNotice}</p> : null}
      </div><div className="detail-block"><span>Relationship</span><p><Tag tone="green">{anonymousOrigin ? "Anonymous origin" : "Connected"}</Tag></p></div><div className="detail-block conversation-summary"><span>Grounded summary</span>{conversationSummary ? <p>{conversationSummary}</p> : <Button size="sm" variant="secondary" onClick={summarizeConversation} disabled={conversationAction !== null || !messages.length}>{conversationAction === "summary" ? "Summarizing…" : "Summarize discussion"}</Button>}</div><div className="detail-actions"><button type="button" aria-label="Search messages from details" onClick={() => { setMessageSearchOpen(true); setDetailsOpen(false); }}><Search size={15} aria-hidden="true" /> Search this conversation</button><button type="button" onClick={muteConversation} disabled={!activeConversation || conversationAction !== null} aria-pressed={muted}><BellOff size={15} /> {conversationAction === "mute" ? "Updating notifications…" : muted ? "Unmute conversation" : "Mute conversation"}</button>{activeConversation?.connectionId ? <Link href="/connections"><UserRound size={15} /> Manage connection</Link> : null}{anonymousOrigin && activeConversation ? <Link aria-label="Open anonymous safety report from details" href={`/report?conversation=${encodeURIComponent(activeConversation.id)}`} className="danger"><ShieldCheck size={15} /> Anonymous safety report</Link> : activeConversation?.peerId ? <Link href={`/report?user=${encodeURIComponent(activeConversation.peerId)}`} className="danger"><ShieldCheck size={15} /> Safety & report</Link> : messages[0] ? <Link href={`/report?message=${encodeURIComponent(messages[0].id)}`} className="danger"><ShieldCheck size={15} /> Report a message</Link> : null}</div></aside> : null}
    </div>
  );
}
