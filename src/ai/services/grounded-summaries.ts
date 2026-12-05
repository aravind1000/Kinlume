import { z } from "zod";
import type { CircleSummary, ConversationSummary } from "@/ai/schemas";

const MAX_RECORDS = 100;
const MAX_CHARACTERS = 20_000;
const MAX_RECORD_CHARACTERS = 4_000;
const MAX_QUOTE_CHARACTERS = 240;

export type ConversationSummaryInput = Readonly<{ id?: string; senderId?: string; sender: string; body: string; replyToId?: string | null; deletedAt?: Date | string | null }>;
export type CircleSummaryInput = Readonly<{ id?: string; title?: string | null; body: string; comments: number; deletedAt?: Date | string | null }>;
export type SummarySource = Readonly<{ id: string; body: string; sender?: string; senderId?: string; replyToId?: string | null; comments?: number; truncated?: boolean }>;
export type SummaryCoverage = Readonly<{ reviewed: number; available: number; truncated: boolean; limitedWindow: true; notes: string }>;
export type SummaryEvidence = Readonly<{ sourceId: string; quote: string }>;
type SummaryContext = Readonly<{ sources: readonly SummarySource[]; coverage: SummaryCoverage }>;

const evidenceSchema = z.object({ sourceId: z.string().min(1).max(160), quote: z.string().trim().min(1).max(MAX_QUOTE_CHARACTERS) });
export const groundedConversationSchema = z.object({
  highlights: z.array(evidenceSchema).max(4),
  decisions: z.array(evidenceSchema).max(10),
  actionItems: z.array(evidenceSchema.extend({ owner: z.string().min(1).max(160) })).max(10),
  unansweredQuestions: z.array(evidenceSchema).max(10),
});
export const groundedCircleSchema = z.object({
  highlights: z.array(evidenceSchema).max(4),
  themes: z.array(z.object({ theme: z.string().min(1).max(120), sourceId: z.string().min(1).max(160) })).max(8),
  unansweredQuestions: z.array(evidenceSchema).max(10),
  suggestedExperts: z.array(z.string().min(1).max(120)).max(8),
});
export type GroundedConversation = z.infer<typeof groundedConversationSchema>;
export type GroundedCircle = z.infer<typeof groundedCircleSchema>;
export type GroundedConversationSummary = ConversationSummary & Readonly<{
  evidence: GroundedConversation;
  coverage: SummaryCoverage;
}>;
export type GroundedCircleSummary = CircleSummary & Readonly<{
  evidence: GroundedCircle;
  coverage: SummaryCoverage;
}>;

function isVisibleBody(body: string, deletedAt: Date | string | null | undefined): boolean {
  return !deletedAt && Boolean(body.trim()) && !/^\[?(?:message|post|content)?\s*(?:deleted|removed)\]?$/i.test(body.trim());
}

/** Inputs are oldest-first. Keep the newest bounded, authorized context only. */
function boundedContext(sources: readonly SummarySource[], notes: string): SummaryContext {
  const selected: SummarySource[] = [];
  const ids = new Set<string>();
  let characters = 0;
  let clipped = false;
  for (let index = sources.length - 1; index >= 0 && selected.length < MAX_RECORDS; index -= 1) {
    const source = sources[index]!;
    if (ids.has(source.id)) continue;
    const remaining = MAX_CHARACTERS - characters;
    if (remaining < 1) break;
    const body = source.body.slice(0, Math.min(remaining, MAX_RECORD_CHARACTERS));
    clipped ||= body.length !== source.body.length;
    selected.push({ ...source, body, ...(body.length !== source.body.length ? { truncated: true } : {}) });
    ids.add(source.id);
    characters += body.length;
  }
  selected.reverse();
  return {
    sources: selected,
    coverage: { reviewed: selected.length, available: sources.length, truncated: clipped || selected.length !== sources.length, limitedWindow: true, notes },
  };
}

export function prepareConversationSummary(messages: readonly ConversationSummaryInput[]): SummaryContext {
  return boundedContext(messages.flatMap((message, index) => isVisibleBody(message.body, message.deletedAt) ? [{
    id: message.id?.slice(0, 160) || `message-${index + 1}`, body: message.body.trim(),
    sender: message.sender.trim().slice(0, 100) || "Member", senderId: message.senderId?.slice(0, 160), replyToId: message.replyToId,
  }] : []), "Only the supplied recent messages are reviewed, not the full conversation. Questions mean no visible later response in this window, not confirmed unresolved tasks.");
}

export function prepareCircleSummary(posts: readonly CircleSummaryInput[]): SummaryContext {
  return boundedContext(posts.flatMap((post, index) => isVisibleBody(post.body, post.deletedAt) ? [{
    id: post.id?.slice(0, 160) || `post-${index + 1}`, body: [post.title?.trim(), post.body.trim()].filter(Boolean).join("\n"),
    comments: Math.max(0, Math.trunc(post.comments)),
  }] : []), "Only the supplied recent posts are reviewed. Questions have no visible replies; comment counts alone do not establish whether other questions were answered.");
}

function sentences(source: SummarySource): string[] {
  return source.body.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.trim()).filter(Boolean).map((sentence) => sentence.slice(0, MAX_QUOTE_CHARACTERS));
}

function evidence(source: SummarySource, quote: string): SummaryEvidence { return { sourceId: source.id, quote }; }
const decisionPattern = /\b(?:agreed|decided|confirmed)\b/i;
const commitmentPattern = /\b(?:i['’]ll|i will|i am going to|i'm going to|i’m going to)\b/i;
const negationPattern = /\b(?:not|never|haven't|hasn't|didn't|isn't|wasn't|cannot|can't|don't|wouldn't)\b/i;

function eligibleQuestions(context: SummaryContext): SummaryEvidence[] {
  return context.sources.flatMap((source, index) => {
    const later = context.sources.slice(index + 1);
    // Explicit replies establish visible response. With legacy messages lacking
    // reply linkage, conservatively suppress questions followed by a response
    // rather than labelling every historical question as unanswered.
    const responded = later.some((message) => message.replyToId === source.id
      || (message.senderId ?? message.sender) !== (source.senderId ?? source.sender)
      || (!message.body.includes("?") && message.body.trim().length > 0));
    if (responded) return [];
    const parts = sentences(source);
    return parts.filter((sentence, sentenceIndex) => sentence.includes("?") && !parts.slice(sentenceIndex + 1).some((part) => !part.includes("?"))).map((quote) => evidence(source, quote));
  }).slice(-10);
}

export function fallbackConversationEvidence(context: SummaryContext): GroundedConversation {
  return {
    highlights: context.sources.slice(-3).map((source) => evidence(source, sentences(source)[0]!)),
    decisions: context.sources.filter((source) => !source.truncated).flatMap((source) => sentences(source).filter((quote) => decisionPattern.test(quote) && !negationPattern.test(quote) && !quote.includes("?")).map((quote) => evidence(source, quote))).slice(-10),
    actionItems: context.sources.filter((source) => !source.truncated).flatMap((source) => sentences(source).filter((quote) => commitmentPattern.test(quote) && !negationPattern.test(quote) && !quote.includes("?")).map((quote) => ({ ...evidence(source, quote), owner: source.senderId ?? source.sender! }))).slice(-10),
    unansweredQuestions: eligibleQuestions(context),
  };
}

function validEvidence(item: SummaryEvidence, context: SummaryContext): boolean {
  return Boolean(item.quote.trim()) && context.sources.some((source) => source.id === item.sourceId && source.body.includes(item.quote));
}

function sameEvidence(left: SummaryEvidence, right: SummaryEvidence): boolean {
  return left.sourceId === right.sourceId && left.quote === right.quote;
}

/** Content is extractive: model prose never becomes an unverified factual claim. */
export function finishConversationSummary(context: SummaryContext, model: unknown): GroundedConversationSummary {
  const fallback = fallbackConversationEvidence(context);
  const parsed = groundedConversationSchema.safeParse(model);
  const candidate = parsed.success ? parsed.data : fallback;
  const filtered = {
    highlights: candidate.highlights.filter((item) => validEvidence(item, context)),
    decisions: candidate.decisions.filter((item) => fallback.decisions.some((allowed) => sameEvidence(allowed, item))),
    actionItems: candidate.actionItems.filter((item) => {
      const source = context.sources.find(({ id }) => id === item.sourceId);
      return fallback.actionItems.some((allowed) => sameEvidence(allowed, item))
        && (item.owner === source?.sender || item.owner === source?.senderId);
    }),
    unansweredQuestions: candidate.unansweredQuestions.filter((item) => fallback.unansweredQuestions.some((allowed) => sameEvidence(allowed, item))),
  };
  const grounded = Object.values(filtered).some((items) => items.length > 0) ? filtered : fallback;
  const highlights = grounded.highlights.length ? grounded.highlights : fallback.highlights;
  const summary = context.sources.length
    ? `Recent conversation highlights (${context.sources.length} messages reviewed): ${highlights.map(({ quote }) => `“${quote}”`).join(" ")}`.slice(0, 1_000)
    : "There is not enough discussion to summarize yet.";
  return {
    summary,
    decisions: grounded.decisions.map(({ quote }) => quote),
    actionItems: grounded.actionItems.map(({ sourceId, quote }) => ({ owner: context.sources.find(({ id }) => id === sourceId)!.sender!, task: quote })),
    unansweredQuestions: grounded.unansweredQuestions.map(({ quote }) => quote),
    evidence: { ...grounded, highlights }, coverage: context.coverage,
  };
}

export function fallbackCircleEvidence(context: SummaryContext, groundedExperts: readonly string[]): GroundedCircle {
  const ignored = new Set(["this", "that", "with", "from", "have", "your", "about", "what", "when", "where", "would", "could", "should", "there", "their"]);
  const counts = new Map<string, { count: number; sourceId: string }>();
  for (const source of context.sources) {
    for (const word of source.body.toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) ?? []) {
      if (!ignored.has(word)) counts.set(word, { count: (counts.get(word)?.count ?? 0) + 1, sourceId: source.id });
    }
  }
  return {
    highlights: context.sources.slice(-3).map((source) => evidence(source, sentences(source)[0]!)),
    themes: [...counts].sort(([left, a], [right, b]) => b.count - a.count || left.localeCompare(right)).slice(0, 8).map(([theme, { sourceId }]) => ({ theme, sourceId })),
    unansweredQuestions: context.sources.filter(({ comments }) => comments === 0).flatMap((source) => sentences(source).filter((quote) => quote.includes("?")).map((quote) => evidence(source, quote))).slice(-10),
    suggestedExperts: [...new Set(groundedExperts.filter((name) => name.trim() && name.length <= 120))].slice(0, 8),
  };
}

export function finishCircleSummary(context: SummaryContext, groundedExperts: readonly string[], model: unknown): GroundedCircleSummary {
  const fallback = fallbackCircleEvidence(context, groundedExperts);
  const parsed = groundedCircleSchema.safeParse(model);
  const candidate = parsed.success ? parsed.data : fallback;
  const filtered = {
    highlights: candidate.highlights.filter((item) => validEvidence(item, context)),
    themes: candidate.themes.filter(({ sourceId, theme }) => context.sources.some((source) => source.id === sourceId && source.body.toLowerCase().includes(theme.toLowerCase()))),
    unansweredQuestions: candidate.unansweredQuestions.filter((item) => fallback.unansweredQuestions.some((allowed) => sameEvidence(allowed, item))),
    suggestedExperts: candidate.suggestedExperts.filter((name) => groundedExperts.includes(name)),
  };
  const grounded = Object.values(filtered).some((items) => items.length > 0) ? filtered : fallback;
  const highlights = grounded.highlights.length ? grounded.highlights : fallback.highlights;
  return {
    summary: context.sources.length ? `Recent Circle highlights (${context.sources.length} posts reviewed): ${highlights.map(({ quote }) => `“${quote}”`).join(" ")}`.slice(0, 1_200) : "There is not enough Circle activity to summarize yet.",
    themes: grounded.themes.map(({ theme }) => theme),
    unansweredQuestions: grounded.unansweredQuestions.map(({ quote }) => quote),
    suggestedExperts: [...new Set(grounded.suggestedExperts)],
    evidence: { ...grounded, highlights }, coverage: context.coverage,
  };
}
