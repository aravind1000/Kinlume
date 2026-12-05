// @vitest-environment jsdom
import React, { StrictMode, useEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import {
  EngagementStreamProvider,
  useEngagementStream,
} from "@/components/nexus/use-engagement-stream";
import { NexusApiError } from "@/components/nexus/api-client";

function streamResponse(frames: string): Response {
  return new Response(new TextEncoder().encode(frames), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function openStreamResponse(frames: string): Response {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frames));
    },
  }), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function Probe({ onConversation }: { onConversation?: () => void }) {
  const stream = useEngagementStream();
  useEffect(() => onConversation ? stream.subscribe("conversation.changed", onConversation) : undefined, [onConversation, stream]);
  return <output data-testid="stream-state">{stream.status}:{String(stream.fallbackActive)}</output>;
}

describe("shared engagement stream client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    mocks.request.mockResolvedValue({ online: true, expiresInSeconds: 60 });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses credentialed fetch, persists only validated cursors per account, and dispatches invalidations", async () => {
    const onConversation = vi.fn();
    window.sessionStorage.setItem("nexion:engagement-stream:current-user", "old-user");
    window.sessionStorage.setItem("nexion:engagement-stream:v1:old-user", "old-cursor");
    const fetchMock = vi.fn().mockResolvedValue(streamResponse(
      "event: reset\nid: opaque-initial\ndata: {\"reason\":\"INITIAL\"}\n\n"
      + "event: conversation.changed\nid: opaque-next\ndata: {\"id\":\"event-1\"}\n\n"
      + "event: close\nid: opaque-close\ndata: {}\n\n",
    ));
    vi.stubGlobal("fetch", fetchMock);

    render(<EngagementStreamProvider userId="user-a"><Probe onConversation={onConversation} /></EngagementStreamProvider>);

    await waitFor(() => expect(onConversation).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith("/api/events/stream", expect.objectContaining({
      credentials: "include",
      cache: "no-store",
      headers: expect.any(Headers),
      signal: expect.any(AbortSignal),
    }));
    const headers = fetchMock.mock.calls[0]![1].headers as Headers;
    expect(headers.has("Last-Event-ID")).toBe(false);
    expect(window.sessionStorage.getItem("nexion:engagement-stream:v1:user-a")).toBe("opaque-close");
    expect(window.sessionStorage.getItem("nexion:engagement-stream:v1:old-user")).toBeNull();
    expect(screen.getByTestId("stream-state").textContent).not.toContain("fallback:true");
  });

  it("enables bounded polling fallback only after three unexpected visible online failures", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId("stream-state").textContent).toBe("fallback:true");
  });

  it("disables fallback after a validated cursor heartbeat recovers the live stream", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError("stream failed"))
      .mockRejectedValueOnce(new TypeError("stream failed"))
      .mockRejectedValueOnce(new TypeError("stream failed"))
      .mockResolvedValueOnce(openStreamResponse("event: cursor\nid: recovered-cursor\ndata: {}\n\n"));
    vi.stubGlobal("fetch", fetchMock);
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);

    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.getByTestId("stream-state").textContent).toBe("fallback:true");

    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(screen.getByTestId("stream-state").textContent).toBe("live:false");
    expect(window.sessionStorage.getItem("nexion:engagement-stream:v1:user-a")).toBe("recovered-cursor");
  });

  it("leaves only one non-aborted connection after React Strict Mode remounts effects", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal);
      return new Promise<Response>(() => undefined);
    }));

    render(<StrictMode><EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider></StrictMode>);
    await waitFor(() => expect(signals.length).toBeGreaterThanOrEqual(1));
    expect(signals.filter((signal) => !signal.aborted)).toHaveLength(1);
  });

  it("clears a rejected cursor and retries without Last-Event-ID", async () => {
    window.sessionStorage.setItem("nexion:engagement-stream:v1:user-a", "stale-cursor");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(streamResponse("event: close\nid: fresh-cursor\ndata: {}\n\n"));
    vi.stubGlobal("fetch", fetchMock);

    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const firstHeaders = fetchMock.mock.calls[0]![1].headers as Headers;
    const secondHeaders = fetchMock.mock.calls[1]![1].headers as Headers;
    expect(firstHeaders.get("Last-Event-ID")).toBe("stale-cursor");
    expect(secondHeaders.has("Last-Event-ID")).toBe(false);
    expect(window.sessionStorage.getItem("nexion:engagement-stream:v1:user-a")).toBe("fresh-cursor");
  });

  it("stops on 401, clears cursor state, and invokes the signed-out callback", async () => {
    const onUnauthorized = vi.fn();
    window.sessionStorage.setItem("nexion:engagement-stream:current-user", "user-a");
    window.sessionStorage.setItem("nexion:engagement-stream:v1:user-a", "expired-session-cursor");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));

    render(
      <EngagementStreamProvider userId="user-a" onUnauthorized={onUnauthorized}>
        <Probe />
      </EngagementStreamProvider>,
    );

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledOnce());
    expect(screen.getByTestId("stream-state").textContent).toBe("signed-out:false");
    expect(window.sessionStorage.getItem("nexion:engagement-stream:current-user")).toBeNull();
    expect(window.sessionStorage.getItem("nexion:engagement-stream:v1:user-a")).toBeNull();
  });

  it("starts paused while hidden and connects without counting a failure after visibility returns", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const fetchMock = vi.fn().mockResolvedValue(streamResponse("event: close\nid: cursor-visible\ndata: {}\n\n"));
    vi.stubGlobal("fetch", fetchMock);

    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await waitFor(() => expect(screen.getByTestId("stream-state").textContent).toBe("paused:false"));
    expect(fetchMock).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(screen.getByTestId("stream-state").textContent).not.toContain("fallback:true");
  });

  it("heartbeats immediately and sequentially every thirty visible online seconds, then pauses while hidden", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request).toHaveBeenCalledWith("/api/presence", expect.objectContaining({ method: "POST" }));

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(2);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(2);
  });

  it("does not duplicate heartbeats during Strict Mode effect probes or rapid lifecycle changes", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    render(<StrictMode><EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider></StrictMode>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(1);
    await act(async () => {
      for (let index = 0; index < 12; index += 1) {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("online"));
      }
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(2);
  });

  it("preserves a per-account heartbeat deadline across remounts while another account can start immediately", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    const first = render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    first.unmount();
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(29_999); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(1);
    render(<EngagementStreamProvider userId="user-b"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(2);
  });

  it("does not queue an immediate heartbeat when lifecycle events arrive during a request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    let resolveHeartbeat!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { resolveHeartbeat = resolve; }));
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
      resolveHeartbeat({ online: true });
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(1);
  });

  it("honors Retry-After across lifecycle changes and remounts without relaxing the server limit", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    mocks.request.mockRejectedValueOnce(new NexusApiError("Wait", 429, "RATE_LIMITED", undefined, undefined, 55_000));
    const first = render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    first.unmount();
    render(<EngagementStreamProvider userId="user-a"><Probe /></EngagementStreamProvider>);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(54_999);
    });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.request.mock.calls.filter(([path]) => path === "/api/presence")).toHaveLength(2);
  });
});
