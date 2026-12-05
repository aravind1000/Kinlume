// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { useTypingSignal } from "@/components/nexus/use-typing-signal";

function Harness({ conversationId, draft, onStop }: { conversationId: string; draft: string; onStop?: (stop: () => void) => void }) {
  const stop = useTypingSignal({ conversationId, enabled: true, activity: draft });
  onStop?.(stop);
  return null;
}

describe("serialized per-tab typing client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    window.sessionStorage.clear();
    mocks.request.mockResolvedValue({ typing: true });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("emits true on activity, refreshes while activity continues, and emits false after inactivity", async () => {
    const view = render(<Harness conversationId="chat-one" draft="h" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/typing", {
      method: "POST",
      body: expect.stringContaining('"typing":true'),
    });
    const firstBody = JSON.parse(mocks.request.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(firstBody.clientInstanceKey).toMatch(/^[0-9a-f-]{36}$/i);

    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); view.rerender(<Harness conversationId="chat-one" draft="he" />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(mocks.request.mock.calls.filter(([, init]) => JSON.parse(init.body as string).typing === true).length).toBeGreaterThanOrEqual(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(JSON.parse(mocks.request.mock.calls.at(-1)![1].body as string)).toMatchObject({ typing: false });
  });

  it("serializes a false tombstone behind an in-flight true and stops on conversation switch", async () => {
    let finish!: () => void;
    mocks.request.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const view = render(<Harness conversationId="chat-one" draft="hello" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    view.rerender(<Harness conversationId="chat-two" draft="" />);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request.mock.calls[1]![0]).toBe("/api/conversations/chat-one/typing");
    expect(JSON.parse(mocks.request.mock.calls[1]![1].body as string)).toMatchObject({ typing: false });
  });

  it("lets send or blur explicitly stop this tab without deleting another tab's state", async () => {
    let stop!: () => void;
    render(<Harness conversationId="chat-one" draft="hello" onStop={(value) => { stop = value; }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { stop(); await vi.advanceTimersByTimeAsync(0); });
    const bodies = mocks.request.mock.calls.map(([, init]) => JSON.parse(init.body as string) as Record<string, unknown>);
    expect(bodies.map(({ typing }) => typing)).toEqual([true, false]);
    expect(bodies[0]?.clientInstanceKey).toBe(bodies[1]?.clientInstanceKey);
  });
});
