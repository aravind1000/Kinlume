import type { z } from "zod";

export type StructuredGenerationRequest<T> = {
  schemaName: string;
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  promptVersion: string;
  fallback: () => T;
  timeoutMs?: number;
  /** Bounded completion budget; providers accept safe integers from 256 to 16,384. */
  maxOutputTokens?: number;
  /** Allow one complete regeneration of malformed or token-truncated JSON. Never retries safety blocks. */
  responseRecovery?: boolean;
  /** Cancels the whole generation, including retry backoff and body reads. */
  signal?: AbortSignal;
  /** Private discussions and onboarding stay local unless explicitly enabled. */
  privateContent?: boolean;
};

export type StructuredGenerationResult<T> = {
  data: T;
  provider: string;
  model: string;
  fallbackUsed: boolean;
  durationMs: number;
  /** Safe diagnostic code only; never contains prompts, response bodies or credentials. */
  fallbackReason?: AIFallbackReason;
};

export type AIFallbackReason =
  | "PRIVATE_CONTENT_DISABLED" | "INPUT_TOO_LARGE" | "INVALID_REQUEST"
  | "RATE_LIMITED" | "AUTHORIZATION" | "MODEL_UNAVAILABLE"
  | "PROVIDER_UNAVAILABLE" | "NETWORK_ERROR" | "TIMEOUT" | "CANCELLED"
  | "BLOCKED_OR_INCOMPLETE" | "INVALID_RESPONSE" | "RESPONSE_TOO_LARGE";

export interface AIProvider {
  readonly name: string;
  generateStructured<T>(request: StructuredGenerationRequest<T>): Promise<StructuredGenerationResult<T>>;
}
