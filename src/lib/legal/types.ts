export const LEGAL_DOCUMENT_KINDS = ["TERMS", "PRIVACY"] as const;

export type LegalDocumentKind = (typeof LEGAL_DOCUMENT_KINDS)[number];

export type LegalDocumentSection = Readonly<{
  heading: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
}>;

export type LegalDocument = Readonly<{
  kind: LegalDocumentKind;
  version: string;
  effectiveAt: string;
  contentHash: string;
  title: string;
  summary: string;
  sections: readonly LegalDocumentSection[];
}>;

export type LegalDocumentIdentity = Readonly<{
  kind: unknown;
  version: unknown;
  contentHash: unknown;
  effectiveAt: unknown;
}>;
