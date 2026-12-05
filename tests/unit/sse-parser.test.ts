import { describe, expect, it, vi } from "vitest";
import { createSseParser, SseProtocolError } from "@/components/nexus/sse-parser";

describe("bounded SSE parser", () => {
  it("parses fragmented CRLF frames, comments, and multiline data", () => {
    const onEvent = vi.fn();
    const parser = createSseParser({ onEvent, maxBufferBytes: 1_024, maxEventBytes: 512 });

    parser.push(new TextEncoder().encode(": keep-alive\r\nevent: conversation.changed\r\nid: cursor-1\r\nda"));
    parser.push(new TextEncoder().encode("ta: {\"id\":\"event-1\",\r\n"));
    parser.push(new TextEncoder().encode("data: \"changed\":true}\r\n\r\n"));
    parser.finish();

    expect(onEvent).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenCalledWith({
      event: "conversation.changed",
      id: "cursor-1",
      data: "{\"id\":\"event-1\",\n\"changed\":true}",
    });
  });

  it("allows comment-only heartbeats and typing frames without durable IDs", () => {
    const onEvent = vi.fn();
    const parser = createSseParser({ onEvent });
    parser.push(": cursor heartbeat\n\nevent: typing.changed\ndata: {\"typing\":true}\n\n");
    parser.finish();

    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith({ event: "typing.changed", data: "{\"typing\":true}" });
  });

  it("parses a bounded retry directive without treating it as an event", () => {
    const onEvent = vi.fn();
    const onRetry = vi.fn();
    const parser = createSseParser({ onEvent, onRetry });
    parser.push("retry: 5000\n\nevent: cursor\ndata: {\"cursor\":\"next\"}\n\n");
    parser.finish();

    expect(onRetry).toHaveBeenCalledWith(5_000);
    expect(onEvent).toHaveBeenCalledWith({ event: "cursor", data: "{\"cursor\":\"next\"}" });
  });

  it.each([
    ["invalid event name", "event: notifications changed\ndata: {}\n\n"],
    ["null in id", "event: cursor\nid: bad\u0000id\ndata: {}\n\n"],
    ["invalid retry", "retry: -1\n\n"],
    ["control character", "event: cursor\ndata: bad\u0001value\n\n"],
  ])("rejects %s", (_label, frame) => {
    const parser = createSseParser({ onEvent: vi.fn() });
    expect(() => parser.push(frame)).toThrow(SseProtocolError);
  });

  it("rejects oversized pending buffers and oversized complete events", () => {
    const buffered = createSseParser({ onEvent: vi.fn(), maxBufferBytes: 24, maxEventBytes: 20 });
    expect(() => buffered.push(`data: ${"x".repeat(30)}`)).toThrow(SseProtocolError);

    const complete = createSseParser({ onEvent: vi.fn(), maxBufferBytes: 100, maxEventBytes: 20 });
    expect(() => complete.push(`event: cursor\ndata: ${"x".repeat(25)}\n\n`)).toThrow(SseProtocolError);
  });

  it("rejects an oversized raw chunk before concatenating or dispatching its many small frames", () => {
    const onEvent = vi.fn();
    const parser = createSseParser({ onEvent, maxBufferBytes: 100, maxEventBytes: 80 });
    const chunk = "event: cursor\ndata: {}\n\n".repeat(8);

    expect(() => parser.push(chunk)).toThrow(SseProtocolError);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("rejects an explicitly empty event id", () => {
    const parser = createSseParser({ onEvent: vi.fn() });
    expect(() => parser.push("event: conversation.changed\nid:\ndata: {}\n\n")).toThrow(SseProtocolError);
  });

  it("rejects a truncated non-comment frame at end of stream", () => {
    const parser = createSseParser({ onEvent: vi.fn() });
    parser.push("event: cursor\ndata: incomplete");
    expect(() => parser.finish()).toThrow(SseProtocolError);
  });
});
