"use client";

export type ApiSuccess<T> = { data: T; meta?: Record<string, unknown> };
export type ApiFailure = {
  error?: { code?: string; message?: string; details?: unknown; requestId?: string };
};

export class NexusApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly retryAfterMs?: number;

  constructor(message: string, status: number, code = "REQUEST_FAILED", details?: unknown, requestId?: string, retryAfterMs?: number) {
    super(message);
    this.name = "NexusApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterMilliseconds(value: string | null): number | undefined {
  if (!value) return undefined;
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) && milliseconds > 0 && milliseconds <= 86_400_000
    ? milliseconds : undefined;
}

export async function apiRequest<T>(path: string, init?: RequestInit, options?: { timeoutMs?: number }): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const requestedTimeout = options?.timeoutMs;
  const timeoutMs = typeof requestedTimeout === "number" && Number.isFinite(requestedTimeout)
    ? Math.min(60_000, Math.max(500, requestedTimeout)) : 30_000;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const cancel = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) cancel();
  else init?.signal?.addEventListener("abort", cancel, { once: true });

  try {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    signal: controller.signal,
    headers,
    credentials: "include",
    cache: "no-store"
  });

  let payload: ApiSuccess<T> | ApiFailure | null = null;
  try {
    payload = (await response.json()) as ApiSuccess<T> | ApiFailure;
  } catch (error) {
    if (controller.signal.aborted) throw error;
    payload = null;
  }

  if (!response.ok) {
    const failure = payload as ApiFailure | null;
    const requestError = new NexusApiError(
      failure?.error?.message ?? "Kinlume could not complete that request.",
      response.status,
      failure?.error?.code,
      failure?.error?.details,
      failure?.error?.requestId,
      retryAfterMilliseconds(response.headers.get("Retry-After"))
    );
    const recoveryPath = getApiAccessRecoveryPath(requestError);
    if (recoveryPath && typeof window !== "undefined" && window.location.pathname !== recoveryPath) {
      window.location.replace(recoveryPath);
    }
    throw requestError;
  }

  if (!payload || !("data" in payload)) {
    throw new NexusApiError("The server returned an unexpected response.", response.status);
  }

  return payload.data;
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    if (timedOut) throw new NexusApiError("This request is taking longer than expected. Refresh to check its status before trying again.", 504, "REQUEST_TIMEOUT");
    if (error instanceof NexusApiError) throw error;
    throw new NexusApiError("We couldn’t reach Kinlume. Check your internet connection, then try again.", 0, "NETWORK_ERROR");
  } finally {
    clearTimeout(timeout);
    init?.signal?.removeEventListener("abort", cancel);
  }
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof NexusApiError && error.status === 401;
}

export function isPlanLimitError(error: unknown): error is NexusApiError {
  return error instanceof NexusApiError && error.code === "PLAN_LIMIT_REACHED";
}

export function isLegalAcceptanceRequired(error: unknown): error is NexusApiError {
  return error instanceof NexusApiError && error.code === "LEGAL_ACCEPTANCE_REQUIRED";
}

export function getApiAccessRecoveryPath(error: unknown): "/legal-acceptance" | null {
  return isLegalAcceptanceRequired(error) ? "/legal-acceptance" : null;
}
