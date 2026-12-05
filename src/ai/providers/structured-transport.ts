import type { AIFallbackReason } from "./provider";

export const MAX_GENERATION_BYTES = 128 * 1024;
export const MAX_OUTPUT_TOKENS = 16_384;

export class GenerationError extends Error {
  constructor(readonly code: AIFallbackReason) { super(code); }
}

/** Bounds fetch and body reads even when a transport does not honor cancellation. */
export function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { void operation.catch(() => undefined); reject(signal.reason); return; }
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new GenerationError("INVALID_RESPONSE");
  const decoder = new TextDecoder();
  let body = "";
  let size = 0;
  try {
    for (;;) {
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_GENERATION_BYTES) throw new GenerationError("RESPONSE_TOO_LARGE");
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally {
    // Do not wait for a stalled upstream stream to acknowledge cancellation.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delayMs);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function retryDelay(response: Response | undefined, attempt: number): number {
  const header = response?.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(delay)) return Math.max(0, delay);
  }
  return 250 * 2 ** attempt + Math.floor(Math.random() * 100);
}

export function validGenerationOptions(request: { timeoutMs?: number; maxOutputTokens?: number }): boolean {
  return (request.timeoutMs === undefined || Number.isFinite(request.timeoutMs) && request.timeoutMs > 0)
    && (request.maxOutputTokens === undefined || Number.isSafeInteger(request.maxOutputTokens) && request.maxOutputTokens >= 256 && request.maxOutputTokens <= MAX_OUTPUT_TOKENS);
}

export const RECOVERY_INSTRUCTION = "Regenerate a complete JSON object satisfying every required schema field and all size limits. Keep text concise enough to finish within the token budget. Do not emit Markdown fences, partial JSON, extra fields, or invented evidence.";
