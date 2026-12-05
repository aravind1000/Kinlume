import type { AgentEvidenceSource } from "@/domain/agent-response";
import { sanitizePlainText } from "@/lib/security/sanitize";
import type { AgentScope } from "@/lib/validation/agent";
import { showMatches } from "./matching-service";
import { globalSearch, reprojectSearchSources, type SearchOptions } from "./search-service";

const sourceType = { people: "user", opportunities: "opportunity", circles: "circle", events: "event" } as const;
const wrapperWords = new Set([
  "find", "search", "show", "recommend", "suggest", "looking", "look", "want", "need", "needs", "someone", "somebody", "person", "people",
  "who", "whom", "what", "which", "that", "with", "without", "understands", "understand", "knows", "know", "skilled", "specializes", "specialising",
  "experience", "experienced", "in", "on", "at", "about", "for", "to", "me", "my", "our", "a", "an", "the", "i", "we", "am", "are", "is", "can", "could", "should", "would",
  "please", "help", "this", "some", "any", "and", "or", "of", "join", "attend", "upcoming", "opportunity", "opportunities", "job", "jobs", "circle", "circles",
  "community", "communities", "group", "groups", "event", "events", "meetup", "meetups", "workshop", "workshops", "conference", "conferences",
  "meet", "meeting", "connect", "connections", "connection", "reconnect", "week", "today", "month", "next", "three", "outside", "normal", "bubble", "network", "startup",
]);
const genericWords = new Set(["product", "building", "goals", "useful", "meaningful", "new", "potential"]);
const specialistWords = new Set(["expert", "experts", "mentor", "mentors"]);

function retrievalQuery(query: string): string {
  // Answer-format instructions are not expertise terms. Strip only an explicit
  // trailing response instruction, retaining actual role/topic constraints.
  return query
    .replace(/(?:[.!?;,]\s*|\s+(?:and|then)\s+)(?:please\s+)?(?:explain\s+(?:why|how\s+(?:they|each)|their\s+fit)|(?:give|provide|include|show)\s+(?:me\s+)?(?:a\s+)?(?:detailed\s+)?(?:explanations?|reasons?|details|summar(?:y|ies))|tell\s+me\s+why)\b[\s\S]*$/iu, "")
    .replace(/\s+(?:in\s+detail|with\s+(?:a\s+)?(?:detailed\s+)?(?:explanations?|reasons?|summar(?:y|ies)))\s*[.!?]*$/iu, "");
}

function queryIntent(query: string, scope: AgentScope) {
  const searchQuery = retrievalQuery(query);
  const quoted = searchQuery.match(/["“]([^"”]{2,200})["”]/u)?.[1]?.trim();
  const extracted = (searchQuery.match(/[\p{L}\p{N}][\p{L}\p{N}_+#.-]*/gu) ?? [])
    .filter((word) => !wrapperWords.has(word.toLowerCase()))
    .map((word) => /^designers?$/i.test(word) ? "design" : /^(founders|developers|engineers|mentors|experts)$/i.test(word) ? word.slice(0, -1) : word);
  const specialist = extracted.some((word) => specialistWords.has(word.toLowerCase()));
  const topicWords = extracted.filter((word) => !specialistWords.has(word.toLowerCase()));
  // "Expert in Kubernetes" is a Kubernetes query, not an AND query requiring
  // the member to call themselves an expert. Bare "mentor" still searches that
  // role instead of spending a discovery credit on unrelated recommendations.
  const words = topicWords.length ? topicWords : extracted;
  const generic = !quoted && words.every((word) => genericWords.has(word.toLowerCase()));
  let type: SearchOptions["type"] = scope;
  if (scope === "all") {
    if (/\b(opportunit(?:y|ies)|jobs?|freelance|internships?|vacanc(?:y|ies))\b/i.test(searchQuery)) type = "opportunities";
    else if (/\b(circles?|communit(?:y|ies)|groups?)\b/i.test(searchQuery)) type = "circles";
    else if (/\b(events?|meetups?|workshops?|conferences?)\b/i.test(searchQuery)) type = "events";
    else if (/\b(who|person|people|someone|somebody|experts?|mentors?|designers?|engineers?|developers?|founders?|cofounders?|meet|connections?|recommend)\b/i.test(searchQuery)) type = "people";
  }
  return {
    term: (quoted ?? words.join(" ")).slice(0, 160) || searchQuery.trim().slice(0, 160),
    type,
    exactPhrase: Boolean(quoted),
    recommendations: type === "people" && generic && !specialist && !/\breconnect\b/i.test(searchQuery),
  };
}

function text(value: unknown, maximum = 160): string {
  return typeof value === "string" ? sanitizePlainText(value, maximum).replace(/\s+/g, " ") : "";
}

function skillsEvidence(skills: readonly string[] | undefined): string[] {
  return [...new Set((skills ?? []).map((skill) => text(skill, 80)).filter(Boolean))].slice(0, 6).map((skill) => `Public skill: ${skill}`);
}

function dateEvidence(label: string, value: Date | null | undefined): string[] {
  return value instanceof Date && Number.isFinite(value.getTime()) ? [`${label}: ${value.toISOString()}`] : [];
}

function source(type: AgentEvidenceSource["type"], id: string, label: string, evidence: string[] = []): AgentEvidenceSource {
  return { type, id, label: text(label, 300), ...(evidence.length ? { evidence: evidence.slice(0, 6) } : {}) };
}

/** Returns a bounded set of authorized search records, not an exhaustive network scan. */
export async function retrieveAgentSources(userId: string, query: string, scope: AgentScope): Promise<{ sources: AgentEvidenceSource[]; term: string }> {
  const intent = queryIntent(query, scope);
  if (intent.recommendations) {
    // Discovery credit is consumed only for a general request for new people,
    // never to pad a failed expertise search or a non-people category.
    const { matches } = await showMatches(userId, 6);
    const sources = matches.map(({ candidate }) => source("user", candidate.id,
      `${candidate.name}${candidate.headline ? ` — ${candidate.headline}` : ""}`, skillsEvidence(candidate.skills)));
    return { sources: [...new Map(sources.map((item) => [`${item.type}:${item.id}`, item])).values()].slice(0, 12), term: intent.term };
  }

  const result = await globalSearch(userId, intent.term, 6, { type: intent.type, offset: 0, ...(intent.exactPhrase ? { exactPhrase: true } : {}) });
  // Never spread database projections into model input. Only these already
  // public fields establish evidence; private graph rows and joining URLs do not.
  const groups = searchSourceGroups(result);
  const unique = new Map<string, AgentEvidenceSource>();
  // Interleave broad-topic groups so six people plus six opportunities cannot
  // crowd all Circles and events out of the twelve-source response.
  for (let index = 0; index < Math.max(...groups.map((group) => group.length)); index += 1) {
    for (const group of groups) {
      const item = group[index];
      if (!item || !item.label || (intent.type !== "all" && item.type !== sourceType[intent.type as keyof typeof sourceType])) continue;
      const key = `${item.type}:${item.id}`;
      if (!unique.has(key)) unique.set(key, item);
      if (unique.size === 12) return { sources: [...unique.values()], term: intent.term };
    }
  }
  return { sources: [...unique.values()], term: intent.term };
}

function searchSourceGroups(result: Awaited<ReturnType<typeof globalSearch>>): AgentEvidenceSource[][] {
  return [
    result.people.map((person) => source("user", person.id, `${person.name}${person.headline ? ` — ${person.headline}` : ""}`, skillsEvidence(person.skills))),
    result.opportunities.map((item) => source("opportunity", item.id, item.title, [
      ...(item.type ? [`Type: ${text(item.type).toLowerCase().replaceAll("_", " ")}`] : []),
      ...(typeof item.remote === "boolean" ? [`Remote: ${item.remote ? "yes" : "no"}`] : []),
      ...dateEvidence("Listed deadline", item.deadline),
    ])),
    result.circles.map((item) => source("circle", item.id, item.name, [
      ...(text(item.description, 240) ? [`Description: ${text(item.description, 240)}`] : []),
      ...(text(item.category, 80) ? [`Category: ${text(item.category, 80)}`] : []),
      ...(Number.isSafeInteger(item.memberCount) && item.memberCount >= 0 ? [`Members: ${item.memberCount}`] : []),
    ])),
    result.events.map((item) => source("event", item.id, item.title, [
      ...dateEvidence("Starts at", item.startsAt),
      ...(item.mode ? [`Format: ${text(item.mode).toLowerCase()}`] : []),
    ])),
  ];
}

/** Current authorization and PUBLIC evidence only; never generates new matches. */
export async function revalidateAgentSources(userId: string, sources: readonly AgentEvidenceSource[], scope: AgentScope): Promise<AgentEvidenceSource[]> {
  const unique = new Map<string, AgentEvidenceSource>();
  for (const item of sources) {
    if (scope !== "all" && item.type !== sourceType[scope]) continue;
    if (!Object.values(sourceType).some((type) => type === item.type) || !item.id || !item.label) continue;
    unique.set(`${item.type}:${item.id}`, item);
    if (unique.size === 12) break;
  }
  if (!unique.size) return [];
  const requested = [...unique.values()];
  const result = await reprojectSearchSources(userId, requested.map(({ type, id }) => ({ type, id })));
  const current = new Map(searchSourceGroups(result).flat().filter((item) => item.label).map((item) => [`${item.type}:${item.id}`, item]));
  return requested.flatMap(({ type, id }) => {
    const item = current.get(`${type}:${id}`);
    return item ? [item] : [];
  });
}
