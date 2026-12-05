import type { NotificationCategory } from "@prisma/client";
import {
  EMAIL_TEMPLATE_KEYS,
  type EmailTemplateKey,
} from "@/server/email/templates";

export const NOTIFICATION_CATEGORIES = [
  "CONNECTIONS",
  "MESSAGES",
  "OPPORTUNITIES",
  "CIRCLES",
  "EVENTS",
  "CONSTELLATIONS",
  "RECOMMENDATIONS",
  "SECURITY",
  "LEGAL",
] as const satisfies readonly NotificationCategory[];

export const NOTIFICATION_DELIVERY_MODES = ["IMMEDIATE", "DAILY", "WEEKLY", "OFF"] as const;

export const ESSENTIAL_NOTIFICATION_CATEGORIES = ["SECURITY", "LEGAL"] as const satisfies readonly NotificationCategory[];

const digestCategories = [
  "CONNECTIONS",
  "MESSAGES",
  "OPPORTUNITIES",
  "CIRCLES",
  "EVENTS",
  "CONSTELLATIONS",
  "RECOMMENDATIONS",
] as const satisfies readonly NotificationCategory[];

export const emailTemplateCategoryRegistry = {
  EMAIL_VERIFICATION: ["SECURITY"],
  PASSWORD_RESET: ["SECURITY"],
  CONNECTION_REQUEST: ["CONNECTIONS"],
  CONNECTION_ACCEPTED: ["CONNECTIONS"],
  REFERRAL_INVITATION: ["CONNECTIONS"],
  OPPORTUNITY_MATCH: ["OPPORTUNITIES"],
  EVENT_REMINDER: ["EVENTS"],
  MODERATION_NOTICE: ["SECURITY"],
  DIGEST: digestCategories,
} as const satisfies Record<EmailTemplateKey, readonly NotificationCategory[]>;

// Keep the runtime registry exhaustive when a template is added without relying
// solely on TypeScript in operational scripts.
if (Object.keys(emailTemplateCategoryRegistry).length !== EMAIL_TEMPLATE_KEYS.length) {
  throw new Error("Email template category registry is incomplete");
}

export function isEssentialNotificationCategory(category: NotificationCategory): boolean {
  return (ESSENTIAL_NOTIFICATION_CATEGORIES as readonly NotificationCategory[]).includes(category);
}

export function emailTemplateSupportsCategory(templateKey: EmailTemplateKey, category: NotificationCategory): boolean {
  return (emailTemplateCategoryRegistry[templateKey] as readonly NotificationCategory[]).includes(category);
}
