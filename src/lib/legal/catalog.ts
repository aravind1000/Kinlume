import { PRIVACY_2026_10_02 } from "./privacy-2026-10-02";
import { TERMS_2026_10_02 } from "./terms-2026-10-02";
import { LEGAL_DOCUMENT_KINDS, type LegalDocument, type LegalDocumentIdentity, type LegalDocumentKind } from "./types";

export const CURRENT_TERMS = TERMS_2026_10_02;
export const CURRENT_PRIVACY = PRIVACY_2026_10_02;

export const CURRENT_LEGAL_DOCUMENTS = Object.freeze({
  TERMS: CURRENT_TERMS,
  PRIVACY: CURRENT_PRIVACY,
} satisfies Readonly<Record<LegalDocumentKind, LegalDocument>>);

function isLegalDocumentKind(value: unknown): value is LegalDocumentKind {
  return typeof value === "string" && (LEGAL_DOCUMENT_KINDS as readonly string[]).includes(value);
}

export function findCurrentLegalDocument(kind: unknown, version: unknown): LegalDocument | null {
  if (!isLegalDocumentKind(kind) || typeof version !== "string") return null;
  const document = CURRENT_LEGAL_DOCUMENTS[kind];
  return document.version === version ? document : null;
}

export function hasCurrentLegalDocumentIdentity(record: LegalDocumentIdentity): boolean {
  const document = findCurrentLegalDocument(record.kind, record.version);
  if (!document || typeof record.contentHash !== "string") return false;

  let effectiveAt: string;
  if (record.effectiveAt instanceof Date) {
    if (Number.isNaN(record.effectiveAt.getTime())) return false;
    effectiveAt = record.effectiveAt.toISOString();
  } else if (typeof record.effectiveAt === "string") {
    effectiveAt = record.effectiveAt;
  } else {
    return false;
  }

  return record.contentHash === document.contentHash && effectiveAt === document.effectiveAt;
}
