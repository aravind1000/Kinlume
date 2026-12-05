import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { ApiError } from "@/lib/http/errors";
import { measureOperation, recordOperationSignal } from "@/lib/observability";
import { getStorageProvider, type StorageProvider } from "@/server/providers/storage";
import { replaceAvatar, replaceLegacyMessageAttachment } from "@/server/services/private-media-service";
import type { AcceptedImageMime } from "@/server/services/image-sanitizer";

const CONFIRMATION = "RECONCILE_SANITIZED_MEDIA";
const MAX_LIMIT = 500;
const usage = `Usage: npm run media:reconcile -- [--limit=1..${MAX_LIMIT}] [--apply --confirm=${CONFIRMATION}]`;
const acceptedMimeTypes = new Set<AcceptedImageMime>(["image/jpeg", "image/png", "image/webp"]);

export type PrivateMediaReconciliationOptions = Readonly<{
  apply: boolean;
  limit: number;
}>;

export type PrivateMediaReconciliationSummary = Readonly<{
  mode: "dry-run" | "apply";
  candidates: number;
  avatarCandidates: number;
  messageCandidates: number;
  reconciled: number;
  failed: number;
  unmanagedAvatarCount: number;
  unmanagedAttachmentCount: number;
  continuationRequired: boolean;
  admissionMarkerUpdated: boolean;
  errors: Readonly<Record<string, number>>;
}>;

type Dependencies = Readonly<{
  database?: PrismaClient;
  providerFor?: (providerName: string) => StorageProvider;
  replace?: typeof replaceAvatar;
  replaceMessage?: typeof replaceLegacyMessageAttachment;
}>;

export function parsePrivateMediaReconciliationArguments(args: readonly string[]): PrivateMediaReconciliationOptions {
  const apply = args.includes("--apply");
  const confirmation = args.filter((argument) => argument.startsWith("--confirm="));
  const limits = args.filter((argument) => argument.startsWith("--limit="));
  const recognized = args.every((argument) => argument === "--apply" || /^--confirm=[A-Z_]+$/.test(argument) || /^--limit=\d+$/.test(argument));
  if (!recognized || confirmation.length > 1 || limits.length > 1) throw new Error(usage);
  if (!apply && confirmation.length) throw new Error(usage);
  if (apply && confirmation[0] !== `--confirm=${CONFIRMATION}`) throw new Error(usage);
  const limit = Number(limits[0]?.slice("--limit=".length) ?? "100");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error(usage);
  return { apply, limit };
}

function addError(errors: Record<string, number>, code: string): void {
  errors[code] = (errors[code] ?? 0) + 1;
}

function failureCode(error: unknown): string {
  if (error instanceof ApiError && error.code === "CONFLICT") return "AVATAR_CHANGED";
  if (error instanceof ApiError && /^[A-Z0-9_]{1,80}$/.test(error.code)) return error.code;
  return "RECONCILIATION_FAILED";
}

async function executePrivateMediaReconciliation(
  options: PrivateMediaReconciliationOptions,
  dependencies: Dependencies = {},
): Promise<PrivateMediaReconciliationSummary> {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > MAX_LIMIT) throw new Error(usage);
  const database = dependencies.database ?? prisma;
  const providerFor = dependencies.providerFor ?? getStorageProvider;
  const replace = dependencies.replace ?? replaceAvatar;
  const replaceMessage = dependencies.replaceMessage ?? replaceLegacyMessageAttachment;
  const avatarCandidates = await database.profile.findMany({
    where: {
      user: { status: "ACTIVE" },
      avatarStorageObjectId: { not: null },
      avatarStorageObject: { is: { purpose: "PROFILE_AVATAR", status: "ATTACHED", sanitizerVersion: null } },
    },
    select: {
      userId: true,
      avatarUrl: true,
      avatarStorageObjectId: true,
      avatarStorageObject: {
        select: { id: true, provider: true, objectKey: true, status: true, sanitizerVersion: true },
      },
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: options.limit,
  });
  const messageCandidates = await database.messageAttachment.findMany({
    where: {
      storageObjectId: { not: null },
      storageObject: { is: { purpose: "MESSAGE_IMAGE", status: "ATTACHED", sanitizerVersion: null } },
      message: {
        deletedAt: null,
        conversation: { status: "ACTIVE" },
        sender: { status: "ACTIVE" },
      },
    },
    select: {
      id: true,
      storageObjectId: true,
      storageObject: { select: { id: true, provider: true, objectKey: true, status: true, sanitizerVersion: true } },
      message: { select: { id: true, senderId: true, conversationId: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: options.limit,
  });
  const [unmanagedAvatarCount, unmanagedAttachmentCount] = await Promise.all([
    database.profile.count({
      where: { user: { status: "ACTIVE" }, avatarUrl: { not: null }, avatarStorageObjectId: null },
    }),
    database.messageAttachment.count({
      where: {
        storageObjectId: null,
        message: { deletedAt: null, conversation: { status: "ACTIVE" } },
      },
    }),
  ]);
  const errors: Record<string, number> = {};
  let reconciled = 0;
  let failed = 0;

  if (options.apply) {
    for (const candidate of avatarCandidates) {
      const object = candidate.avatarStorageObject;
      if (!object || candidate.avatarStorageObjectId !== object.id) {
        failed += 1;
        addError(errors, "INVENTORY_CHANGED");
        continue;
      }
      try {
        const provider = providerFor(object.provider);
        // The object key comes only from inventory. Legacy avatarUrl is never fetched.
        const source = await provider.read(object.objectKey);
        if (!source) {
          failed += 1;
          addError(errors, "SOURCE_MISSING");
          continue;
        }
        if (!acceptedMimeTypes.has(source.contentType as AcceptedImageMime)) {
          failed += 1;
          addError(errors, "UNSUPPORTED_SOURCE_TYPE");
          continue;
        }
        await replace(
          candidate.userId,
          { data: source.data, mimeType: source.contentType as AcceptedImageMime },
          provider,
          { expectedPreviousObjectId: object.id },
        );
        reconciled += 1;
      } catch (error) {
        failed += 1;
        addError(errors, failureCode(error));
      }
    }
    for (const candidate of messageCandidates) {
      const object = candidate.storageObject;
      if (!object || candidate.storageObjectId !== object.id) {
        failed += 1;
        addError(errors, "INVENTORY_CHANGED");
        continue;
      }
      try {
        const provider = providerFor(object.provider);
        const source = await provider.read(object.objectKey);
        if (!source) {
          failed += 1;
          addError(errors, "SOURCE_MISSING");
          continue;
        }
        if (!acceptedMimeTypes.has(source.contentType as AcceptedImageMime)) {
          failed += 1;
          addError(errors, "UNSUPPORTED_SOURCE_TYPE");
          continue;
        }
        await replaceMessage({
          attachmentId: candidate.id,
          expectedStorageObjectId: object.id,
          messageId: candidate.message.id,
          conversationId: candidate.message.conversationId,
          ownerId: candidate.message.senderId,
          upload: { data: source.data, mimeType: source.contentType as AcceptedImageMime },
        }, provider);
        reconciled += 1;
      } catch (error) {
        failed += 1;
        addError(errors, failureCode(error));
      }
    }
  }

  const candidates = avatarCandidates.length + messageCandidates.length;
  const continuationRequired = avatarCandidates.length === options.limit || messageCandidates.length === options.limit;
  const admissionMarkerUpdated = options.apply
    && failed === 0
    && !continuationRequired
    && unmanagedAvatarCount === 0
    && unmanagedAttachmentCount === 0;
  if (admissionMarkerUpdated) {
    const markerSummary = JSON.stringify({ candidates, reconciled, unmanagedAvatarCount, unmanagedAttachmentCount });
    await database.$executeRaw(Prisma.sql`
      INSERT INTO "WorkerRun" (
        "name", "state", "lastStartedAt", "lastCompletedAt", "lastHealthyCheckAt", "lastHealthyApplyAt",
        "lastErrorCode", "lastSummary", "createdAt", "updatedAt"
      ) VALUES (
        'private-media-reconciliation', 'SUCCEEDED'::"WorkerRunState", clock_timestamp(), clock_timestamp(),
        clock_timestamp(), clock_timestamp(), NULL, CAST(${markerSummary} AS jsonb), clock_timestamp(), clock_timestamp()
      )
      ON CONFLICT ("name") DO UPDATE SET
        "state" = EXCLUDED."state", "lastStartedAt" = EXCLUDED."lastStartedAt",
        "lastCompletedAt" = EXCLUDED."lastCompletedAt", "lastHealthyCheckAt" = EXCLUDED."lastHealthyCheckAt",
        "lastHealthyApplyAt" = EXCLUDED."lastHealthyApplyAt", "lastErrorCode" = NULL,
        "lastSummary" = EXCLUDED."lastSummary", "updatedAt" = EXCLUDED."updatedAt"
    `);
  }

  return {
    mode: options.apply ? "apply" : "dry-run",
    candidates,
    avatarCandidates: avatarCandidates.length,
    messageCandidates: messageCandidates.length,
    reconciled,
    failed,
    unmanagedAvatarCount,
    unmanagedAttachmentCount,
    continuationRequired,
    admissionMarkerUpdated,
    errors,
  };
}

export async function runPrivateMediaReconciliation(
  options: PrivateMediaReconciliationOptions,
  dependencies: Dependencies = {},
): Promise<PrivateMediaReconciliationSummary> {
  return measureOperation("worker.run", { worker: "private-media-reconciliation" }, async () => {
    const result = await executePrivateMediaReconciliation(options, dependencies);
    if (result.failed > 0) {
      recordOperationSignal("worker.run", {
        worker: "private-media-reconciliation",
        outcome: "error",
        error: "internal",
      });
    }
    return result;
  });
}
