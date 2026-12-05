import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

export const GET = apiRoute(async () => ok({
  terms: {
    kind: CURRENT_LEGAL_DOCUMENTS.TERMS.kind,
    version: CURRENT_LEGAL_DOCUMENTS.TERMS.version,
    effectiveAt: CURRENT_LEGAL_DOCUMENTS.TERMS.effectiveAt,
    contentHash: CURRENT_LEGAL_DOCUMENTS.TERMS.contentHash,
    href: "/terms",
  },
  privacy: {
    kind: CURRENT_LEGAL_DOCUMENTS.PRIVACY.kind,
    version: CURRENT_LEGAL_DOCUMENTS.PRIVACY.version,
    effectiveAt: CURRENT_LEGAL_DOCUMENTS.PRIVACY.effectiveAt,
    contentHash: CURRENT_LEGAL_DOCUMENTS.PRIVACY.contentHash,
    href: "/privacy",
  },
}));
