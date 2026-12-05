export type SseFrame = Readonly<{
  event: string;
  data: string;
  id?: string;
}>;

export class SseProtocolError extends Error {
  constructor(message = "The engagement stream returned an invalid event") {
    super(message);
    this.name = "SseProtocolError";
  }
}

type SseParserOptions = Readonly<{
  onEvent: (frame: SseFrame) => void;
  onRetry?: (milliseconds: number) => void;
  maxBufferBytes?: number;
  maxEventBytes?: number;
}>;

type SseParser = Readonly<{
  push: (chunk: Uint8Array | string) => void;
  finish: () => void;
}>;

const DEFAULT_MAX_BUFFER_BYTES = 128 * 1_024;
const DEFAULT_MAX_EVENT_BYTES = 64 * 1_024;
const MAX_ID_LENGTH = 1_024;
const eventName = /^[a-z][a-z0-9.-]{0,63}$/;
const forbiddenControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function nextBoundary(value: string): { index: number; length: number } | null {
  const candidates = ["\r\n\r\n", "\n\n", "\r\r"]
    .map((delimiter) => ({ index: value.indexOf(delimiter), length: delimiter.length }))
    .filter(({ index }) => index >= 0)
    .sort((left, right) => left.index - right.index || right.length - left.length);
  return candidates[0] ?? null;
}

function positiveLimit(value: number | undefined, fallback: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) throw new RangeError(`${label} must be a positive integer`);
  return resolved;
}

export function createSseParser(options: SseParserOptions): SseParser {
  const maxBufferBytes = positiveLimit(options.maxBufferBytes, DEFAULT_MAX_BUFFER_BYTES, "SSE buffer limit");
  const maxEventBytes = positiveLimit(options.maxEventBytes, DEFAULT_MAX_EVENT_BYTES, "SSE event limit");
  if (maxEventBytes > maxBufferBytes) throw new RangeError("SSE event limit cannot exceed the buffer limit");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  let finished = false;
  let failed = false;

  function protocolFailure(): never {
    failed = true;
    buffer = "";
    throw new SseProtocolError();
  }

  function parseFrame(frame: string): void {
    if (byteLength(frame) > maxEventBytes || forbiddenControls.test(frame)) protocolFailure();
    const data: string[] = [];
    let event: string | undefined;
    let id: string | undefined;
    let retry: number | undefined;

    for (const line of frame.split(/\r\n|\n|\r/u)) {
      if (!line || line.startsWith(":")) continue;
      const separator = line.indexOf(":");
      const field = separator < 0 ? line : line.slice(0, separator);
      let value = separator < 0 ? "" : line.slice(separator + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (forbiddenControls.test(field) || forbiddenControls.test(value)) protocolFailure();

      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") id = value;
      else if (field === "retry") {
        if (!/^\d{1,5}$/.test(value)) protocolFailure();
        retry = Number(value);
        if (retry < 250 || retry > 60_000) protocolFailure();
      }
    }

    if (retry !== undefined) options.onRetry?.(retry);
    if (event === undefined && data.length === 0 && id === undefined) return;
    if (!event || !eventName.test(event) || data.length === 0) protocolFailure();
    if (id !== undefined && (id.length === 0 || id.length > MAX_ID_LENGTH || forbiddenControls.test(id))) protocolFailure();
    options.onEvent({ event, data: data.join("\n"), ...(id === undefined ? {} : { id }) });
  }

  function drain(): void {
    for (;;) {
      const boundary = nextBoundary(buffer);
      if (!boundary) break;
      const frame = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      parseFrame(frame);
    }
    if (byteLength(buffer) > maxBufferBytes) protocolFailure();
  }

  function push(chunk: Uint8Array | string): void {
    if (finished || failed) throw new SseProtocolError("The engagement stream parser is closed");
    const chunkBytes = typeof chunk === "string" ? byteLength(chunk) : chunk.byteLength;
    if (chunkBytes > maxBufferBytes) protocolFailure();
    try {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    } catch {
      protocolFailure();
    }
    drain();
  }

  function finish(): void {
    if (finished || failed) throw new SseProtocolError("The engagement stream parser is closed");
    finished = true;
    try {
      buffer += decoder.decode();
    } catch {
      protocolFailure();
    }
    drain();
    if (buffer.trim().length > 0) protocolFailure();
    buffer = "";
  }

  return { push, finish };
}
