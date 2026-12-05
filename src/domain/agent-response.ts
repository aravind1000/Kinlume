import type { AgentResponse } from "@/ai/schemas";
import type { AgentScope } from "@/lib/validation/agent";

/** Only authorized, explicitly projected facts belong here, never raw database rows. */
export type AgentEvidenceSource = { type: string; id: string; label: string; evidence?: readonly string[] };
export type AgentProvenance = { mode: "AI" | "FALLBACK" | "LOCAL"; provider?: string; notice?: string };
export type AgentAnswerContext = { scope: AgentScope; term: string };

export function suggestedAgentQueries(term: string, scope: AgentScope): string[] {
  const topic = term.replace(/["\r\n]/g, " ").trim().slice(0, 90);
  if (!topic) return [];
  const queries: Record<AgentScope, string[]> = {
    all: [`Find people with "${topic}"`, `Find opportunities for "${topic}"`, `Find circles about "${topic}"`],
    people: [`Find people with "${topic}"`],
    opportunities: [`Find opportunities for "${topic}"`],
    circles: [`Find circles about "${topic}"`],
    events: [`Find events about "${topic}"`],
  };
  // Suggestions are independent requests, not promises of unimplemented chat memory.
  return queries[scope];
}

export function localAgentAnswer(
  query: string,
  sources: readonly AgentEvidenceSource[],
  context: AgentAnswerContext = { scope: "all", term: "" },
): AgentResponse {
  const scopeActions = { people: "SHOW_PEOPLE", opportunities: "SHOW_OPPORTUNITIES", circles: "SHOW_CIRCLES", events: "SHOW_EVENTS" } as const;
  const typeActions = { user: "SHOW_PEOPLE", opportunity: "SHOW_OPPORTUNITIES", circle: "SHOW_CIRCLES", event: "SHOW_EVENTS" } as const;
  const firstType = sources[0]?.type;
  const action: AgentResponse["action"] = context.scope !== "all" ? scopeActions[context.scope]
    : firstType && firstType in typeActions ? typeActions[firstType as keyof typeof typeActions] : "NONE";
  const nextSteps: Record<string, string> = {
    user: "Open their profile, check the public skills against your goal, and ask whether they have time for a small first conversation. A search result is not a commitment to help.",
    opportunity: "Open the opportunity to check the requirements and current terms before applying. Confirm the scope and expected outcome with its creator.",
    circle: "Read the Circle's description and rules, then join if it fits. Start with one specific question about what you are trying to achieve.",
    event: "Open the event to confirm the date, format and available places before you RSVP. Prepare one question to discuss with attendees.",
  };
  const paragraphs = sources.length ? [
    `I found ${sources.length} result${sources.length === 1 ? "" : "s"} in current records${context.scope === "all" ? "" : ` within ${context.scope}`}. Here is the available evidence to help you decide what to explore.`,
    "What the records show\n" + sources.slice(0, 6).map((source, index) =>
      `${index + 1}. ${source.label}${source.evidence?.length ? `\n${source.evidence.slice(0, 3).join("; ")}` : "\nOnly the public title or headline is available here; check the linked record for more context."}`,
    ).join("\n\n"),
    "Suggested next step\n" + [...new Set(sources.map(({ type }) => nextSteps[type]).filter(Boolean))].slice(0, 3).join("\n"),
    "This is a limited search, not a complete ranking of the network. Availability, interest and suitability still need to be confirmed. Nothing has been sent or changed on your behalf.",
  ] : [
    `I could not find a grounded result${context.scope === "all" ? "" : ` within ${context.scope}`} for this request. That does not mean nobody can help; there may not be a visible record matching all the search terms yet.`,
    "Try a more focused search\n1. Start with one concrete skill or topic, such as Python, product design or mentoring.\n2. Remove extra requirements, then compare the linked records yourself.\n3. Choose People, Opportunities, Circles or Events to narrow the kind of result you want.",
    "Make the next connection useful\nWrite down the outcome you want, the help you need and what you can contribute. You can add that context to your profile or publish an opportunity so other people can discover it.",
  ];
  if (/\breconnect\b/i.test(query)) paragraphs.push("Reconnection note\nThis search has not read your conversations or relationship history. Use Connections or Messages to review people you already know before reaching out.");
  if (/\bteam\b/i.test(query)) paragraphs.push("For a team proposal, open Human Compiler and describe the product, needed skills and outcome. You can review the proposed roles before explicitly creating a constellation.");
  return {
    answer: paragraphs.join("\n\n"), action,
    entityIds: sources.map(({ id }) => id),
    sources: sources.map(({ type, id, label }) => ({ type, id, label })),
    followUps: suggestedAgentQueries(context.term, context.scope),
  };
}
