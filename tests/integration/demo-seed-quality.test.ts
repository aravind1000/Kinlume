import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildMatchEvidence, DeterministicMatchStrategy, scoreMatch } from "@/domain/matching";
import { matchingGraphInclude, matchingProfile } from "@/server/services/matching-graph";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("Demo seed quality tests require the disposable local nexus_test database.");
  }
}

const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;
const anonymousPairs = [
  ["rahul-bhat@nexus.demo", "diya-chopra@nexus.demo"],
  ["leena-thomas@nexus.demo", "varun-arora@nexus.demo"],
  ["siddharth-jain@nexus.demo", "aisha-khan@nexus.demo"],
  ["ananya-desai@nexus.demo", "manav-gupta@nexus.demo"],
] as const;

describeWithDatabase("deterministic demo matching quality", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let recommendationCandidateWhere: typeof import("@/server/services/matching-service").recommendationCandidateWhere;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ recommendationCandidateWhere } = await import("@/server/services/matching-service"));
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
  });

  it("never records demo legal acceptance before a document becomes effective", async () => {
    const violations = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS "count"
      FROM "LegalAcceptance" acceptance
      JOIN "LegalDocumentVersion" document ON document."id" = acceptance."documentVersionId"
      WHERE acceptance."acceptedAt" < document."effectiveAt"
    `;
    expect(violations[0]?.count).toBe(0n);
  });

  it.each(anonymousPairs)("grounds the anonymous introduction pair %s -> %s in current graph evidence", async (senderEmail, recipientEmail) => {
    const [sender, recipient] = await Promise.all([
      prisma.user.findUnique({ where: { email: senderEmail }, include: matchingGraphInclude }),
      prisma.user.findUnique({ where: { email: recipientEmail }, include: matchingGraphInclude }),
    ]);

    expect(sender, `${senderEmail} must exist in the deterministic demo seed`).not.toBeNull();
    expect(recipient, `${recipientEmail} must exist in the deterministic demo seed`).not.toBeNull();
    const senderProfile = matchingProfile(sender!);
    const evidence = buildMatchEvidence(senderProfile, matchingProfile(recipient!));
    expect(evidence.hasCoreEvidence, "A stored demo score cannot substitute for current core evidence").toBe(true);
    expect(scoreMatch(evidence.signals, { observedFactors: evidence.observedFactors }).score).toBeGreaterThanOrEqual(20);

    await expect(prisma.match.findFirst({
      where: {
        userId: sender!.id,
        candidateId: recipient!.id,
        status: { in: ["GENERATED", "SHOWN", "VIEWED", "SAVED"] },
      },
      select: { id: true },
    })).resolves.not.toBeNull();

    const eligible = await prisma.user.findMany({
      where: recommendationCandidateWhere(sender!.id),
      include: matchingGraphInclude,
    });
    expect(eligible.length, "The bounded retrieval rotation must cover the complete demo candidate pool").toBeLessThanOrEqual(80);
    const ranked = new DeterministicMatchStrategy().rank(eligible.map((candidate) => {
      const candidateEvidence = buildMatchEvidence(senderProfile, matchingProfile(candidate));
      return {
        id: candidate.id,
        signals: candidateEvidence.signals,
        observedFactors: candidateEvidence.observedFactors,
        diversityKeys: candidateEvidence.diversityKeys,
        hasCoreEvidence: candidateEvidence.hasCoreEvidence,
        eligibility: {
          candidateId: candidate.id,
          accountActive: true,
          discoverable: true,
          discoveryMode: "VISIBLE" as const,
          blockedByViewer: false,
          blockedViewer: false,
          reportedUnsafe: false,
          privacyAllowsMatching: true,
          ageSafetyCompatible: true,
        },
      };
    }), { limit: 50, minimumScore: 20 });
    expect(ranked.some(({ candidateId }) => candidateId === recipient!.id), "The public match list must be able to select the intended pair").toBe(true);
  });
});
