import { createHmac } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { ApiError, badRequest } from "@/lib/http/errors";
import {
  getModerationProvider,
  ModerationProviderError,
  type ModerationDecisionKind,
  type ModerationProvider,
} from "@/server/providers/moderation";

export const moderationSurfaces = [
  "PROFILE",
  "ONBOARDING",
  "PROFILE_GRAPH",
  "CONNECTION_REQUEST",
  "CONNECTION_INTRODUCTION",
  "ANONYMOUS_CONTEXT",
  "MESSAGE",
  "SOCIAL_POST",
  "SOCIAL_COMMENT",
  "NEED",
  "OFFER",
  "EXPERT_PROFILE",
  "JOURNEY",
  "JOURNEY_POST",
  "OPPORTUNITY",
  "OPPORTUNITY_APPLICATION",
  "OPPORTUNITY_EXTRACTION",
  "CIRCLE",
  "CIRCLE_POST",
  "CIRCLE_COMMENT",
  "EVENT",
  "CONSTELLATION_OBJECTIVE",
  "CONSTELLATION_INVITATION",
  "CONSTELLATION_MESSAGE",
  "CONSTELLATION_TASK",
  "CONSTELLATION_NOTES",
  "REPORT_DETAILS",
  "UPLOAD_METADATA",
  "PROFILE_AVATAR",
  "MESSAGE_IMAGE",
  "POST_IMAGE",
] as const;

export type ModerationSurface = typeof moderationSurfaces[number];

export type ModerationEvaluation = Readonly<{
  actorId: string;
  surface: ModerationSurface;
  sourceId?: string;
  contentHash: string;
  decision: ModerationDecisionKind;
  labels: readonly string[];
  confidence: number;
  provider: string;
  model?: string;
  providerRequestId?: string;
  durationMs: number;
  attempts: number;
  evaluatedAt: Date;
}>;

type EvaluationOptions = Readonly<{
  provider?: ModerationProvider;
  hashSecret?: string;
  now?: () => Date;
}>;

const inputSchema = z.object({
  actorId: z.string().trim().min(1).max(191),
  surface: z.enum(moderationSurfaces),
  content: z.string().min(1).max(65_536),
  sourceId: z.string().trim().min(1).max(191).optional(),
}).strict();

const safeDecisionSchema = z.object({
  decision: z.enum(["ALLOW", "FLAG", "HOLD"]),
  labels: z.array(z.string().min(1).max(64)).max(16),
  confidence: z.number().finite().min(0).max(1),
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128).optional(),
  providerRequestId: z.string().min(1).max(128).optional(),
  durationMs: z.number().int().min(0).max(5_000),
  attempts: z.number().int().min(1).max(2),
}).strict();

function contentFingerprint(secret: string, surface: ModerationSurface, content: string | Uint8Array): string {
  const hash = createHmac("sha256", secret)
    .update("nexion:moderation-content:v1\0", "utf8")
    .update(surface, "utf8")
    .update("\0", "utf8");
  if (typeof content === "string") hash.update(content, "utf8");
  else hash.update(content);
  return hash.digest("hex");
}

function safeEvaluation(
  rawDecision: Awaited<ReturnType<ModerationProvider["checkText"]>>,
  input: { actorId: string; surface: ModerationSurface; sourceId?: string; contentHash: string },
  now: () => Date,
): ModerationEvaluation {
  const safe = safeDecisionSchema.safeParse({
    decision: rawDecision.decision,
    labels: [...rawDecision.labels],
    confidence: rawDecision.confidence,
    provider: rawDecision.provider,
    model: rawDecision.model,
    providerRequestId: rawDecision.providerRequestId,
    durationMs: rawDecision.durationMs,
    attempts: rawDecision.attempts,
  });
  if (!safe.success) throw new ModerationProviderError("INVALID_RESPONSE", false, "Moderation provider returned an invalid response");
  return {
    actorId: input.actorId,
    surface: input.surface,
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    contentHash: input.contentHash,
    decision: safe.data.decision,
    labels: safe.data.labels,
    confidence: safe.data.confidence,
    provider: safe.data.provider,
    ...(safe.data.model ? { model: safe.data.model } : {}),
    ...(safe.data.providerRequestId ? { providerRequestId: safe.data.providerRequestId } : {}),
    durationMs: safe.data.durationMs,
    attempts: safe.data.attempts,
    evaluatedAt: now(),
  };
}

function unavailable(): ApiError {
  return new ApiError(503, "PROVIDER_ERROR", "Content safety checks are temporarily unavailable. Please try again shortly.");
}

/**
 * Executes only the provider phase. Callers must recheck authorization and
 * commit the evaluation with the source mutation in a short transaction.
 */
export async function evaluateContent(
  rawInput: { actorId: string; surface: ModerationSurface; content: string; sourceId?: string },
  options: EvaluationOptions = {},
): Promise<ModerationEvaluation> {
  const parsed = inputSchema.safeParse(rawInput);
  if (!parsed.success) throw badRequest("Content moderation input is invalid");
  const provider = options.provider ?? getModerationProvider();
  const secret = options.hashSecret ?? getEnv().AUTH_SECRET;
  if (secret.length < 32) throw unavailable();

  try {
    const rawDecision = await provider.checkText({ text: parsed.data.content, surface: parsed.data.surface });
    return safeEvaluation(rawDecision, {
      actorId: parsed.data.actorId,
      surface: parsed.data.surface,
      ...(parsed.data.sourceId ? { sourceId: parsed.data.sourceId } : {}),
      contentHash: contentFingerprint(secret, parsed.data.surface, parsed.data.content),
    }, options.now ?? (() => new Date()));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unavailable();
  }
}

export async function evaluateImageContent(
  input: { actorId: string; surface: "PROFILE_AVATAR" | "MESSAGE_IMAGE" | "POST_IMAGE"; bytes: Uint8Array; sourceId?: string },
  options: EvaluationOptions = {},
): Promise<ModerationEvaluation> {
  if (
    !input.actorId
    || input.actorId.length > 191
    || !(input.bytes instanceof Uint8Array)
    || input.bytes.byteLength < 1
    || input.bytes.byteLength > 2 * 1024 * 1024
    || (input.sourceId !== undefined && (!input.sourceId || input.sourceId.length > 191))
  ) throw badRequest("Image moderation input is invalid");
  const provider = options.provider ?? getModerationProvider();
  const secret = options.hashSecret ?? getEnv().AUTH_SECRET;
  if (secret.length < 32) throw unavailable();
  try {
    const rawDecision = await provider.checkImage({ bytes: input.bytes, mimeType: "image/webp", surface: input.surface });
    return safeEvaluation(rawDecision, {
      actorId: input.actorId,
      surface: input.surface,
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      contentHash: contentFingerprint(secret, input.surface, input.bytes),
    }, options.now ?? (() => new Date()));
  } catch {
    throw unavailable();
  }
}
