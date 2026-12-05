import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import type { EmailMessage } from "@/server/providers/email";

export const EMAIL_TEMPLATE_KEYS = [
  "EMAIL_VERIFICATION",
  "PASSWORD_RESET",
  "CONNECTION_REQUEST",
  "CONNECTION_ACCEPTED",
  "REFERRAL_INVITATION",
  "OPPORTUNITY_MATCH",
  "EVENT_REMINDER",
  "MODERATION_NOTICE",
  "DIGEST",
] as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

const boundedText = (maximum: number) => z.string().trim().min(1).max(maximum);
const opaqueToken = z.string().min(16).max(2_048).refine((value) => !/[\u0000-\u001F\u007F]/.test(value), "Token contains control characters");
const sourceId = z.string().trim().min(1).max(200);
const actionPath = z.string().trim().min(1).max(1_000).refine(
  (value) => value.startsWith("/") && !value.startsWith("//") && !/[\u0000-\u001F\u007F]/.test(value),
  "Action path must be a same-origin path",
);

const requestSchema = z.discriminatedUnion("templateKey", [
  z.object({ templateKey: z.literal("EMAIL_VERIFICATION"), templateVersion: z.literal(1), data: z.object({ token: opaqueToken }).strict() }).strict(),
  z.object({ templateKey: z.literal("PASSWORD_RESET"), templateVersion: z.literal(1), data: z.object({ token: opaqueToken }).strict() }).strict(),
  z.object({ templateKey: z.literal("CONNECTION_REQUEST"), templateVersion: z.literal(1), data: z.object({ actorName: boundedText(160) }).strict() }).strict(),
  z.object({ templateKey: z.literal("CONNECTION_ACCEPTED"), templateVersion: z.literal(1), data: z.object({ actorName: boundedText(160) }).strict() }).strict(),
  z.object({ templateKey: z.literal("REFERRAL_INVITATION"), templateVersion: z.literal(1), data: z.object({ inviterName: boundedText(160), referralCode: boundedText(160) }).strict() }).strict(),
  z.object({ templateKey: z.literal("OPPORTUNITY_MATCH"), templateVersion: z.literal(1), data: z.object({ opportunityId: sourceId, opportunityTitle: boundedText(240) }).strict() }).strict(),
  z.object({ templateKey: z.literal("EVENT_REMINDER"), templateVersion: z.literal(1), data: z.object({ eventId: sourceId, eventTitle: boundedText(240), startsAt: z.string().datetime(), timezone: boundedText(100) }).strict() }).strict(),
  z.object({ templateKey: z.literal("MODERATION_NOTICE"), templateVersion: z.literal(1), data: z.object({ title: boundedText(200), message: boundedText(4_000), actionPath: actionPath.optional() }).strict() }).strict(),
  z.object({
    templateKey: z.literal("DIGEST"),
    templateVersion: z.literal(1),
    data: z.object({
      heading: boundedText(200),
      items: z.array(z.object({ title: boundedText(240), actionPath }).strict()).min(1).max(50),
    }).strict(),
  }).strict(),
]);

export type EmailTemplateRequest = z.infer<typeof requestSchema>;

export function validateEmailTemplateRequest(input: unknown): EmailTemplateRequest {
  return requestSchema.parse(input);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function absoluteUrl(appOrigin: string, path: string): string {
  const origin = new URL(appOrigin);
  if (origin.username || origin.password || !["http:", "https:"].includes(origin.protocol)) {
    throw new Error("Email template origin is invalid");
  }
  return new URL(path, origin.origin).toString();
}

function tokenUrl(appOrigin: string, path: string, token: string): string {
  const url = new URL(path, new URL(appOrigin).origin);
  url.searchParams.set("token", token);
  return url.toString();
}

function rawHtmlDocument(title: string, paragraphs: readonly string[], action?: { label: string; url: string }, list?: readonly { title: string; url: string }[]): string {
  const paragraphHtml = paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("");
  const actionHtml = action ? `<p><a href="${escapeHtml(action.url)}">${escapeHtml(action.label)}</a></p>` : "";
  const listHtml = list?.length
    ? `<ul>${list.map((item) => `<li><a href="${escapeHtml(item.url)}">${escapeHtml(item.title)}</a></li>`).join("")}</ul>`
    : "";
  return `<!doctype html><html lang="en"><body><h1>${escapeHtml(title)}</h1>${paragraphHtml}${listHtml}${actionHtml}<p>Kinlume — meet the people you didn&apos;t know you needed.</p></body></html>`;
}

function htmlDocument(title: string, paragraphs: readonly string[], action?: { label: string; url: string }, list?: readonly { title: string; url: string }[]): string {
  return rawHtmlDocument(title, paragraphs, action, list).replace("\u00e2\u20ac\u201d", "&mdash;");
}

export function renderEmailTemplate(
  input: EmailTemplateRequest,
  options: { appOrigin?: string } = {},
): EmailMessage {
  const request = validateEmailTemplateRequest(input);
  const appOrigin = options.appOrigin ?? getEnv().NEXT_PUBLIC_APP_URL;

  switch (request.templateKey) {
    case "EMAIL_VERIFICATION": {
      const url = tokenUrl(appOrigin, "/verify-email", request.data.token);
      const text = `Welcome to Kinlume. Verify your email: ${url}`;
      return { to: "", subject: "Verify your Kinlume email", text, html: htmlDocument("Verify your Kinlume email", ["Welcome to Kinlume."], { label: "Verify email", url }), tags: ["email-verification"] };
    }
    case "PASSWORD_RESET": {
      const url = tokenUrl(appOrigin, "/reset-password", request.data.token);
      return { to: "", subject: "Reset your Kinlume password", text: `Reset your password: ${url}`, html: htmlDocument("Reset your password", ["Use this secure link to choose a new Kinlume password."], { label: "Reset password", url }), tags: ["password-reset"] };
    }
    case "CONNECTION_REQUEST": {
      const url = absoluteUrl(appOrigin, "/connections");
      return { to: "", subject: "A new Kinlume connection request", text: `${request.data.actorName} would like to connect with you on Kinlume. Review the request: ${url}`, html: htmlDocument("A meaningful connection may be waiting", [`${request.data.actorName} would like to connect with you on Kinlume.`], { label: "Review request", url }), tags: ["connection-request"] };
    }
    case "CONNECTION_ACCEPTED": {
      const url = absoluteUrl(appOrigin, "/connections");
      return { to: "", subject: "Your Kinlume connection was accepted", text: `${request.data.actorName} accepted your connection request. Open Kinlume: ${url}`, html: htmlDocument("Your connection was accepted", [`${request.data.actorName} accepted your connection request.`], { label: "Open connection", url }), tags: ["connection-accepted"] };
    }
    case "REFERRAL_INVITATION": {
      const url = new URL("/signup", new URL(appOrigin).origin);
      url.searchParams.set("ref", request.data.referralCode);
      return { to: "", subject: `${request.data.inviterName} invited you to Kinlume`, text: `Meet the people you didn't know you needed: ${url}`, html: htmlDocument("You are invited to Kinlume", [`${request.data.inviterName} invited you to meet useful people beyond your current network.`], { label: "Accept invitation", url: url.toString() }), tags: ["referral"] };
    }
    case "OPPORTUNITY_MATCH": {
      const url = absoluteUrl(appOrigin, `/opportunities/${encodeURIComponent(request.data.opportunityId)}`);
      return { to: "", subject: "A relevant Kinlume opportunity", text: `${request.data.opportunityTitle} may be relevant to you. Review it: ${url}`, html: htmlDocument("An opportunity matched your profile", [request.data.opportunityTitle], { label: "Review opportunity", url }), tags: ["opportunity-match"] };
    }
    case "EVENT_REMINDER": {
      const url = absoluteUrl(appOrigin, `/events/${encodeURIComponent(request.data.eventId)}`);
      const detail = `${request.data.eventTitle} starts at ${request.data.startsAt} (${request.data.timezone}).`;
      return { to: "", subject: `Reminder: ${request.data.eventTitle}`, text: `${detail} Event details: ${url}`, html: htmlDocument("Event reminder", [detail], { label: "View event", url }), tags: ["event-reminder"] };
    }
    case "MODERATION_NOTICE": {
      const url = request.data.actionPath ? absoluteUrl(appOrigin, request.data.actionPath) : undefined;
      return { to: "", subject: request.data.title, text: `${request.data.title}\n${request.data.message}${url ? ` ${url}` : ""}`, html: htmlDocument(request.data.title, [request.data.message], url ? { label: "Review account", url } : undefined), tags: ["moderation-notice"] };
    }
    case "DIGEST": {
      const items = request.data.items.map((item) => ({ title: item.title, url: absoluteUrl(appOrigin, item.actionPath) }));
      const text = [request.data.heading, ...items.map((item) => `${item.title}: ${item.url}`)].join("\n");
      return { to: "", subject: request.data.heading, text, html: htmlDocument(request.data.heading, ["A short summary of useful activity from Kinlume."], undefined, items), tags: ["digest"] };
    }
  }
}
