import { performance } from "node:perf_hooks";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { measureOperation } from "@/lib/observability";

export type ModerationDecisionKind = "ALLOW" | "FLAG" | "HOLD";
export type ModerationTextInput = Readonly<{ text: string; surface?: string }>;
export type ModerationImageInput = Readonly<{ bytes: Uint8Array; mimeType: "image/jpeg" | "image/png" | "image/webp"; surface?: string }>;

export type ModerationDecision = Readonly<{
  decision: ModerationDecisionKind;
  /** Compatibility projection for writers not yet migrated to the three-state contract. */
  allowed: boolean;
  labels: readonly string[];
  confidence: number;
  provider: string;
  model?: string;
  providerRequestId?: string;
  durationMs: number;
  attempts: number;
}>;

export type ModerationProviderErrorCode =
  | "INVALID_REQUEST"
  | "REJECTED"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "TIMEOUT"
  | "INVALID_RESPONSE";

export class ModerationProviderError extends Error {
  constructor(readonly code: ModerationProviderErrorCode, readonly retryable: boolean, message: string) {
    super(message);
    this.name = "ModerationProviderError";
  }
}

export interface ModerationProvider {
  readonly name: string;
  checkText(input: string | ModerationTextInput): Promise<ModerationDecision>;
  checkImage(input: ModerationImageInput): Promise<ModerationDecision>;
}

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_SANITIZED_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const TOTAL_BUDGET_MS = 5_000;

function normalizedTextInput(input: string | ModerationTextInput): Required<ModerationTextInput> {
  const value = typeof input === "string"
    ? { text: input, surface: "UNSPECIFIED" }
    : { text: input.text, surface: input.surface ?? "UNSPECIFIED" };
  if (!value.text || Buffer.byteLength(value.text, "utf8") > MAX_TEXT_BYTES || !/^[A-Z0-9_]{1,64}$/.test(value.surface)) {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation request is invalid");
  }
  return value;
}

function validateImageInput(input: ModerationImageInput): void {
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_SANITIZED_IMAGE_BYTES) {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation request is invalid");
  }
  if (!["image/jpeg", "image/png", "image/webp"].includes(input.mimeType)) {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation request is invalid");
  }
  if (input.surface && !/^[A-Z0-9_]{1,64}$/.test(input.surface)) {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation request is invalid");
  }
}

function completedDecision(input: Omit<ModerationDecision, "allowed">): ModerationDecision {
  return { ...input, allowed: input.decision !== "HOLD" };
}

const holdPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bkill yourself\b/i, "self_harm_harassment"],
  [/\b(?:password|one[- ]?time passcode|otp)\s*[:=]\s*\S+/i, "credential_exposure"],
  [/\b(?:child sexual|sexual content involving (?:a )?minor)\b/i, "child_safety"],
];

const flagPatterns: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcredit card number\b/i, "sensitive_financial_request"],
  [/\b(?:guaranteed returns?|double your money|wire (?:me|us))\b/i, "possible_scam"],
  [/(?:https?:\/\/\S+\s*){4,}/i, "possible_spam"],
];

export class DeterministicModerationProvider implements ModerationProvider {
  readonly name = "deterministic-local";

  async checkText(input: string | ModerationTextInput): Promise<ModerationDecision> {
    return measureOperation("provider.moderation", { provider: "deterministic" }, async () => {
      const started = performance.now();
      const { text } = normalizedTextInput(input);
      const holdLabels = holdPatterns.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
      const flagLabels = flagPatterns.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
      const kind: ModerationDecisionKind = holdLabels.length ? "HOLD" : flagLabels.length ? "FLAG" : "ALLOW";
      return completedDecision({
        decision: kind,
        labels: [...new Set([...holdLabels, ...flagLabels])],
        confidence: kind === "ALLOW" ? 0.96 : 0.92,
        provider: this.name,
        model: "rules-v1",
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        attempts: 1,
      });
    });
  }

  async checkImage(input: ModerationImageInput): Promise<ModerationDecision> {
    return measureOperation("provider.moderation", { provider: "deterministic" }, async () => {
      const started = performance.now();
      validateImageInput(input);
      return completedDecision({
        decision: "ALLOW",
        labels: [],
        confidence: 0.5,
        provider: this.name,
        model: "rules-v1-no-image-classifier",
        durationMs: Math.max(0, Math.round(performance.now() - started)),
        attempts: 1,
      });
    });
  }
}

const outputSchema = z.object({
  decision: z.enum(["ALLOW", "FLAG", "HOLD"]),
  labels: z.array(z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/)).max(16),
  confidence: z.number().finite().min(0).max(1),
  requestId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
}).strict();

type HttpModerationConfiguration = Readonly<{ endpoint: string; apiKey: string; model: string }>;

function safeEndpoint(value: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation endpoint is invalid");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation endpoint must be a canonical HTTPS URL");
  }
  return endpoint;
}

async function boundedResponseText(response: Response): Promise<string> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new ModerationProviderError("INVALID_RESPONSE", false, "Moderation provider returned an invalid response");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        throw new ModerationProviderError("INVALID_RESPONSE", false, "Moderation provider returned an invalid response");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
    if (size > MAX_RESPONSE_BYTES) await response.body.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function statusError(status: number): ModerationProviderError {
  if (status === 408) return new ModerationProviderError("TIMEOUT", true, "Moderation is temporarily unavailable");
  if (status === 429) return new ModerationProviderError("RATE_LIMITED", true, "Moderation is temporarily unavailable");
  if (status >= 500) return new ModerationProviderError("UNAVAILABLE", true, "Moderation is temporarily unavailable");
  return new ModerationProviderError("REJECTED", false, "Moderation provider rejected the request");
}

export class HttpModerationProvider implements ModerationProvider {
  readonly name = "http";
  private readonly endpoint: URL;

  constructor(private readonly configuration: HttpModerationConfiguration) {
    this.endpoint = safeEndpoint(configuration.endpoint);
    if (!configuration.apiKey || configuration.apiKey.length > 4_096 || !configuration.model || configuration.model.length > 128) {
      throw new ModerationProviderError("INVALID_REQUEST", false, "Moderation provider configuration is invalid");
    }
  }

  async checkText(input: string | ModerationTextInput): Promise<ModerationDecision> {
    const normalized = normalizedTextInput(input);
    return this.evaluate({ type: "text", model: this.configuration.model, surface: normalized.surface, content: normalized.text });
  }

  async checkImage(input: ModerationImageInput): Promise<ModerationDecision> {
    validateImageInput(input);
    return this.evaluate({
      type: "image",
      model: this.configuration.model,
      surface: input.surface ?? "UNSPECIFIED",
      mimeType: input.mimeType,
      contentBase64: Buffer.from(input.bytes).toString("base64"),
    });
  }

  private async evaluate(body: Record<string, string>): Promise<ModerationDecision> {
    return measureOperation("provider.moderation", { provider: "http" }, async () => {
      const started = performance.now();
      const deadline = started + TOTAL_BUDGET_MS;
      let lastError: ModerationProviderError | undefined;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const remainingMs = Math.floor(deadline - performance.now());
        if (remainingMs <= 0) throw new ModerationProviderError("TIMEOUT", true, "Moderation is temporarily unavailable");
        try {
          const response = await fetch(this.endpoint, {
            method: "POST",
            headers: { authorization: `Bearer ${this.configuration.apiKey}`, "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(body),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(remainingMs),
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            throw statusError(response.status);
          }
          const raw = await boundedResponseText(response);
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(raw) as unknown;
          } catch {
            throw new ModerationProviderError("INVALID_RESPONSE", false, "Moderation provider returned an invalid response");
          }
          const parsed = outputSchema.safeParse(parsedJson);
          if (!parsed.success) throw new ModerationProviderError("INVALID_RESPONSE", false, "Moderation provider returned an invalid response");
          return completedDecision({
            decision: parsed.data.decision,
            labels: parsed.data.labels,
            confidence: parsed.data.confidence,
            provider: this.name,
            model: this.configuration.model,
            ...(parsed.data.requestId ? { providerRequestId: parsed.data.requestId } : {}),
            durationMs: Math.max(0, Math.round(performance.now() - started)),
            attempts: attempt,
          });
        } catch (error) {
          const classified = error instanceof ModerationProviderError
            ? error
            : error instanceof DOMException && error.name === "TimeoutError"
              ? new ModerationProviderError("TIMEOUT", true, "Moderation is temporarily unavailable")
              : new ModerationProviderError("UNAVAILABLE", true, "Moderation is temporarily unavailable");
          lastError = classified;
          if (!classified.retryable || attempt === 2) throw classified;
        }
      }
      throw lastError ?? new ModerationProviderError("UNAVAILABLE", true, "Moderation is temporarily unavailable");
    });
  }
}

export function getModerationProvider(): ModerationProvider {
  const env = getEnv();
  if (env.MODERATION_PROVIDER === "http" && env.MODERATION_API_URL && env.MODERATION_API_KEY) {
    return new HttpModerationProvider({ endpoint: env.MODERATION_API_URL, apiKey: env.MODERATION_API_KEY, model: env.MODERATION_MODEL });
  }
  return new DeterministicModerationProvider();
}
