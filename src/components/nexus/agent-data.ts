import { z } from "zod";
import { agentResponseSchema } from "@/ai/schemas";

export const agentScopes = ["all", "people", "opportunities", "circles", "events"] as const;
export type AgentScope = typeof agentScopes[number];

const sourceSchema = z.object({
  type: z.enum(["user", "opportunity", "circle", "event"]),
  id: z.string().trim().min(1).max(256),
  label: z.string().trim().min(1).max(600),
});
const envelopeSchema = z.object({
  response: agentResponseSchema.extend({
    action: agentResponseSchema.shape.action.default("NONE"),
    sources: z.array(sourceSchema).max(12),
    entityIds: z.array(z.string()).max(12).default([]),
    followUps: z.array(z.string().trim().min(1).max(160)).max(4).default([]),
  }),
  provenance: z.object({
    mode: z.enum(["AI", "FALLBACK", "LOCAL"]),
    provider: z.string().trim().min(1).max(80).optional(),
    notice: z.string().trim().min(1).max(400).optional(),
  }).optional(),
  usage: z.object({
    used: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative().nullable(),
    remaining: z.number().int().nonnegative().nullable(),
  }).optional(),
});

export type AgentSource = z.infer<typeof sourceSchema>;
export type AgentAnswer = z.infer<typeof envelopeSchema>["response"];
export type AgentUsage = z.infer<typeof envelopeSchema>["usage"];
export type AgentProvenance = z.infer<typeof envelopeSchema>["provenance"];

export type AgentAnswerBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string }
  | { type: "list"; ordered: boolean; start: number; items: string[] };

// A deliberately small text formatter: no HTML, executable links, or embedded media.
export function agentAnswerBlocks(answer: string): AgentAnswerBlock[] {
  const blocks: AgentAnswerBlock[] = [];
  const paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "paragraph", text: paragraph.splice(0).join("\n") });
  };
  for (const raw of answer.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const heading = /^#{1,3}\s+(.+)$/.exec(line);
    const bullet = /^(?:[-*•]\s+|\d{1,3}[.)]\s+)(.+)$/.exec(line);
    if (heading?.[1]) {
      flush(); blocks.push({ type: "heading", text: heading[1] });
    } else if (bullet?.[1]) {
      flush();
      const number = /^(\d{1,3})[.)]\s+/.exec(line);
      const ordered = number !== null;
      const previous = blocks.at(-1);
      if (previous?.type === "list" && previous.ordered === ordered) previous.items.push(bullet[1]);
      else blocks.push({ type: "list", ordered, start: number ? Number(number[1]) : 1, items: [bullet[1]] });
    } else paragraph.push(line);
  }
  flush();
  return blocks;
}

export function parseAgentAnswer(payload: unknown) {
  const result = envelopeSchema.safeParse(payload);
  if (!result.success) return null;
  const unique = new Map(result.data.response.sources.map((source) => [`${source.type}:${source.id}`, source]));
  const sources = [...unique.values()];
  return {
    ...result.data,
    response: {
      ...result.data.response,
      sources,
      entityIds: [...new Set(result.data.response.entityIds)].filter((id) => sources.some((source) => source.id === id)),
      followUps: [...new Set(result.data.response.followUps)],
    },
  };
}

export function agentSourceHref(source: AgentSource) {
  const routes = { user: "/profile", opportunity: "/opportunities", circle: "/circles", event: "/events" };
  return `${routes[source.type]}/${encodeURIComponent(source.id)}`;
}
