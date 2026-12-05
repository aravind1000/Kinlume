import type { PrismaClient } from "@prisma/client";
import { CURRENT_LEGAL_DOCUMENTS } from "../../../src/lib/legal/catalog";

export async function currentLegalAcceptanceData(prisma: PrismaClient, acceptedAt = new Date()) {
  const documents = await prisma.legalDocumentVersion.findMany({
    where: {
      OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({ kind: document.kind, version: document.version })),
    },
    select: { id: true },
  });
  if (documents.length !== 2) throw new Error("Browser fixtures require the exact current legal document catalog.");
  return {
    adultEligibilityConfirmedAt: acceptedAt,
    legalAcceptances: {
      create: documents.map(({ id: documentVersionId }) => ({
        documentVersionId,
        acceptedAt,
        evidenceFormatVersion: 1,
        evidenceKeyVersion: 1,
      })),
    },
  };
}
