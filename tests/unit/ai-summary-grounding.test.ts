import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fallbackCircleEvidence, fallbackConversationEvidence, finishCircleSummary, finishConversationSummary,
  prepareCircleSummary, prepareConversationSummary,
} from "@/ai/services/grounded-summaries";
import { summarizeCircle, summarizeConversation } from "@/ai/services/nexus-ai";
import { resetEnvForTests } from "@/lib/config/env";
import { resetAIProviderForTests } from "@/ai/providers";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetEnvForTests(); resetAIProviderForTests(); });

const conversation = [
  { id: "m1", senderId: "u1", sender: "Asha", body: "We agreed to test onboarding on Friday." },
  { id: "m2", senderId: "u2", sender: "Ben", body: "I'll prepare the interview guide. Who will recruit participants?" },
];

describe("grounded extractive conversation summaries", () => {
  it("returns exact evidence and actual sender names for explicit commitments", () => {
    const context = prepareConversationSummary(conversation);
    const result = finishConversationSummary(context, fallbackConversationEvidence(context));
    expect(result.decisions).toEqual([conversation[0]!.body]);
    expect(result.actionItems).toEqual([{ owner: "Ben", task: "I'll prepare the interview guide." }]);
    expect(result.evidence.actionItems).toEqual([{ sourceId: "m2", owner: "u2", quote: "I'll prepare the interview guide." }]);
    expect(result.unansweredQuestions).toEqual(["Who will recruit participants?"]);
    expect(result.coverage).toMatchObject({ reviewed: 2, available: 2, truncated: false, limitedWindow: true });
  });

  it("does not label replied-to historic questions as unanswered", () => {
    const context = prepareConversationSummary([
      ...conversation,
      { id: "m3", senderId: "u1", sender: "Asha", body: "I'll recruit the participants.", replyToId: "m2" },
    ]);
    expect(fallbackConversationEvidence(context).unansweredQuestions).toEqual([]);
  });

  it("recognizes a same-message answer without creating a false unanswered question", () => {
    const context = prepareConversationSummary([{ sender: "Asha", body: "When is the meeting? It is at 4pm." }]);
    expect(fallbackConversationEvidence(context).unansweredQuestions).toEqual([]);
  });

  it("ignores deleted or empty records and keeps the newest bounded window", () => {
    const context = prepareConversationSummary([
      { sender: "Asha", body: "private deleted content", deletedAt: new Date() },
      { sender: "Asha", body: "[deleted]" }, { sender: "Asha", body: " " },
      ...Array.from({ length: 110 }, (_, index) => ({ id: `m${index}`, sender: "Asha", body: `Record ${index}.` })),
    ]);
    expect(context.sources).toHaveLength(100);
    expect(context.sources[0]?.id).toBe("m10");
    expect(context.sources.at(-1)?.id).toBe("m109");
    expect(context.coverage).toMatchObject({ truncated: true, available: 110 });
    expect(JSON.stringify(context)).not.toContain("private deleted content");
  });

  it("bounds prompt content and refuses commitments from truncated records", () => {
    const context = prepareConversationSummary(Array.from({ length: 100 }, (_, index) => ({ id: `m${index}`, sender: "Asha", body: `I'll do task ${index}. ${"long context ".repeat(1000)}` })));
    expect(context.sources.reduce((total, { body }) => total + body.length, 0)).toBeLessThanOrEqual(20_000);
    expect(context.coverage.truncated).toBe(true);
    expect(fallbackConversationEvidence(context).actionItems).toEqual([]);
  });

  it("does not promote suggestions, questions, or negation into commitments", () => {
    const context = prepareConversationSummary([
      { sender: "Asha", body: "We should ship on Friday. We have not agreed on a release. I'll never share your data. Can we agree on a date?" },
    ]);
    expect(fallbackConversationEvidence(context)).toMatchObject({ decisions: [], actionItems: [] });
  });

  it.each(["invented source", "invented quote", "wrong owner", "negation cherry-pick"])("rejects unsupported model evidence: %s", (caseName) => {
    const context = prepareConversationSummary([...conversation, { id: "m3", senderId: "u1", sender: "Asha", body: "I have not agreed to share the private guide." }]);
    const fallback = fallbackConversationEvidence(context);
    const proposed = structuredClone(fallback);
    if (caseName === "invented source") proposed.highlights.push({ sourceId: "missing", quote: "A new fact." });
    if (caseName === "invented quote") proposed.highlights.push({ sourceId: "m1", quote: "We raised ten million dollars." });
    if (caseName === "wrong owner") proposed.actionItems[0]!.owner = "CEO";
    if (caseName === "negation cherry-pick") proposed.decisions.push({ sourceId: "m3", quote: "agreed to share the private guide." });
    const result = finishConversationSummary(context, proposed);
    if (caseName === "wrong owner") {
      expect(result.actionItems).toEqual([]);
      expect(result.decisions).toEqual([conversation[0]!.body]);
    } else {
      expect(result.evidence).toEqual(fallback);
      expect(result.actionItems[0]?.owner).toBe("Ben");
    }
  });

  it("does not accept model claims that an already replied-to question is unanswered", () => {
    const context = prepareConversationSummary([...conversation, { id: "m3", sender: "Asha", body: "I'll recruit participants." }]);
    const proposed = { ...fallbackConversationEvidence(context), unansweredQuestions: [{ sourceId: "m2", quote: "Who will recruit participants?" }] };
    expect(finishConversationSummary(context, proposed).unansweredQuestions).toEqual([]);
  });

  it("falls back if every model item is ungrounded", () => {
    const context = prepareConversationSummary(conversation);
    const fallback = fallbackConversationEvidence(context);
    expect(finishConversationSummary(context, { highlights: [{ sourceId: "invented", quote: "invented" }], decisions: [], actionItems: [], unansweredQuestions: [] }).evidence).toEqual(fallback);
  });
});

describe("grounded Circle summaries", () => {
  const posts = [
    { id: "p1", title: "Kubernetes mentoring", body: "Who can review this Kubernetes deployment?", comments: 0 },
    { id: "p2", title: "Deployment review", body: "Can someone explain the error?", comments: 2 },
  ];

  it("identifies zero-reply questions but never claims replied-to questions were solved", () => {
    const context = prepareCircleSummary(posts);
    const result = finishCircleSummary(context, ["Priya"], fallbackCircleEvidence(context, ["Priya"]));
    expect(result.unansweredQuestions).toEqual([posts[0]!.body]);
    expect(result.themes).toContain("kubernetes");
    expect(result.suggestedExperts).toEqual(["Priya"]);
    expect(result.coverage.notes).toContain("do not establish");
  });

  it.each(["expert", "theme", "quote", "replied question"])("rejects unsupported Circle %s", (caseName) => {
    const context = prepareCircleSummary(posts);
    const fallback = fallbackCircleEvidence(context, ["Priya"]);
    const proposed = structuredClone(fallback);
    if (caseName === "expert") proposed.suggestedExperts.push("Invented founder");
    if (caseName === "theme") proposed.themes.push({ sourceId: "p1", theme: "unrelated fundraising" });
    if (caseName === "quote") proposed.highlights.push({ sourceId: "p1", quote: "Fabricated activity" });
    if (caseName === "replied question") proposed.unansweredQuestions.push({ sourceId: "p2", quote: posts[1]!.body });
    expect(finishCircleSummary(context, ["Priya"], proposed).evidence).toEqual(fallback);
  });

  it("has useful empty states without inventing Circle activity", () => {
    const context = prepareCircleSummary([]);
    const result = finishCircleSummary(context, [], fallbackCircleEvidence(context, []));
    expect(result.summary).toContain("not enough");
    expect(result.evidence.highlights).toEqual([]);
    expect(result.suggestedExperts).toEqual([]);
  });
});

describe("private summary external-provider gate", () => {
  it.each(["gemini", "openai-compatible"])("never transmits conversation or Circle content to %s by default", async (provider) => {
    vi.stubEnv("AI_PROVIDER", provider);
    vi.stubEnv("AI_API_KEY", "synthetic-test-provider-key");
    vi.stubEnv("AI_EXTERNAL_PRIVATE_CONTENT", "false");
    resetEnvForTests(); resetAIProviderForTests();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await summarizeConversation(conversation)).decisions).toHaveLength(1);
    expect((await summarizeCircle([{ body: "Who can help?", comments: 0 }], [])).unansweredQuestions).toEqual(["Who can help?"]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
