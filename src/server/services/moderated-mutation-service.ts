import { randomUUID } from "node:crypto";
import { Prisma, type ModerationEvidencePurpose, type ModerationSubjectType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { ApiError } from "@/lib/http/errors";
import type { ModerationEvaluation } from "@/server/services/moderation-policy";
import type { ModerationEvidenceKeyring } from "@/server/services/moderation-evidence-crypto";
import { encryptModerationEvidence, getModerationEvidenceKeyring } from "@/server/services/moderation-evidence-crypto";

type Subject = Readonly<{ type: ModerationSubjectType; id: string }>;
type EvidenceInput = Readonly<{ content: string; context?: string; purpose?: ModerationEvidencePurpose; expiresAt?: Date }>;

type TransactionDatabase = Readonly<{
  $transaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
}>;

type ModeratedMutationInput<T> = Readonly<{
  database?: TransactionDatabase;
  evaluate: () => Promise<ModerationEvaluation>;
  subject: Subject;
  authorize: (tx: Prisma.TransactionClient) => Promise<void>;
  publish: (tx: Prisma.TransactionClient) => Promise<T>;
  evidence?: EvidenceInput;
  evidenceKeyring?: ModerationEvidenceKeyring;
}>;

function held(): ApiError {
  return new ApiError(422, "CONTENT_HELD", "This content is being held for safety review and was not published");
}

function validateEvaluation(evaluation: ModerationEvaluation, subject: Subject): void {
  if (evaluation.sourceId && evaluation.sourceId !== subject.id) throw new Error("Moderation source does not match the committed subject");
}

async function createReview(
  tx: Prisma.TransactionClient,
  checkId: string,
  subject: Subject,
): Promise<{ id: string }> {
  await tx.$queryRaw(Prisma.sql`
    SELECT true AS "locked"
    FROM pg_advisory_xact_lock(hashtextextended(${`${subject.type}:${subject.id}`}, 7331882451::bigint))
  `);
  const existing = await tx.moderationReview.findFirst({
    where: { subjectType: subject.type, subjectId: subject.id, status: { in: ["OPEN", "CLAIMED"] } },
    select: { id: true },
  });
  if (existing) return existing;
  return tx.moderationReview.create({
    data: { checkId, subjectType: subject.type, subjectId: subject.id, status: "OPEN" },
    select: { id: true },
  });
}

async function recordEvaluation(
  tx: Prisma.TransactionClient,
  evaluation: ModerationEvaluation,
  subject: Subject,
  evidence: EvidenceInput | undefined,
  keyring: ModerationEvidenceKeyring,
): Promise<void> {
  const check = await tx.moderationCheck.create({
    data: {
      actorId: evaluation.actorId,
      surface: evaluation.surface,
      subjectType: subject.type,
      subjectId: subject.id,
      contentHash: evaluation.contentHash,
      decision: evaluation.decision,
      labels: [...evaluation.labels],
      confidence: evaluation.confidence,
      provider: evaluation.provider,
      model: evaluation.model,
      providerRequestId: evaluation.providerRequestId,
      durationMs: evaluation.durationMs,
      attempts: evaluation.attempts,
      createdAt: evaluation.evaluatedAt,
    },
    select: { id: true },
  });
  if (evaluation.decision === "ALLOW") return;
  const review = await createReview(tx, check.id, subject);
  if (!evidence) return;
  const evidenceId = randomUUID();
  const purpose = evidence.purpose ?? (evaluation.decision === "HOLD" ? "QUARANTINE" : "REVIEW");
  const envelope = encryptModerationEvidence(keyring, { evidenceId, subjectType: subject.type, subjectId: subject.id, purpose }, {
    content: evidence.content,
    ...(evidence.context ? { context: evidence.context } : {}),
  });
  await tx.moderationEvidence.create({
    data: {
      id: evidenceId,
      reviewId: review.id,
      purpose,
      subjectType: subject.type,
      subjectId: subject.id,
      cryptoVersion: envelope.cryptoVersion,
      encryptionKeyId: envelope.keyId,
      ciphertext: new Uint8Array(envelope.ciphertext),
      nonce: new Uint8Array(envelope.nonce),
      authTag: new Uint8Array(envelope.authTag),
      expiresAt: evidence.expiresAt ?? new Date(evaluation.evaluatedAt.getTime() + 90 * 24 * 60 * 60_000),
    },
  });
}

/**
 * Provider evaluation deliberately completes before any transaction opens.
 * Authorization is then rechecked inside the same transaction that publishes
 * the source and stores the bounded moderation record.
 */
export async function executeModeratedMutation<T>(input: ModeratedMutationInput<T>): Promise<T> {
  const evaluation = await input.evaluate();
  validateEvaluation(evaluation, input.subject);
  const database: TransactionDatabase = input.database ?? {
    $transaction: <R>(operation: (tx: Prisma.TransactionClient) => Promise<R>) => prisma.$transaction(operation),
  };
  const keyring = input.evidenceKeyring ?? getModerationEvidenceKeyring();
  if (evaluation.decision === "HOLD") {
    await database.$transaction(async (tx) => {
      await input.authorize(tx);
      await recordEvaluation(tx, evaluation, input.subject, input.evidence, keyring);
    });
    throw held();
  }
  return database.$transaction(async (tx) => {
    await input.authorize(tx);
    const result = await input.publish(tx);
    await recordEvaluation(tx, evaluation, input.subject, input.evidence, keyring);
    return result;
  });
}
