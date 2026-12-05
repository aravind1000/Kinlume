import { describe, expect, it } from "vitest";
import { EMAIL_TEMPLATE_KEYS } from "@/server/email/templates";
import {
  ESSENTIAL_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_DELIVERY_MODES,
  emailTemplateCategoryRegistry,
  emailTemplateSupportsCategory,
  isEssentialNotificationCategory,
} from "@/server/services/notification-category-registry";

describe("notification category registry", () => {
  it("covers every immutable email template and every product category", () => {
    expect(Object.keys(emailTemplateCategoryRegistry).sort()).toEqual([...EMAIL_TEMPLATE_KEYS].sort());
    expect(NOTIFICATION_CATEGORIES).toEqual([
      "CONNECTIONS", "MESSAGES", "OPPORTUNITIES", "CIRCLES", "EVENTS",
      "CONSTELLATIONS", "RECOMMENDATIONS", "SECURITY", "LEGAL",
    ]);
    expect(NOTIFICATION_DELIVERY_MODES).toEqual(["IMMEDIATE", "DAILY", "WEEKLY", "OFF"]);
  });

  it("locks security and legal while keeping digest categories explicit", () => {
    expect(ESSENTIAL_NOTIFICATION_CATEGORIES).toEqual(["SECURITY", "LEGAL"]);
    expect(isEssentialNotificationCategory("SECURITY")).toBe(true);
    expect(isEssentialNotificationCategory("CONNECTIONS")).toBe(false);
    expect(emailTemplateSupportsCategory("EMAIL_VERIFICATION", "SECURITY")).toBe(true);
    expect(emailTemplateSupportsCategory("EMAIL_VERIFICATION", "CIRCLES")).toBe(false);
    expect(emailTemplateSupportsCategory("DIGEST", "OPPORTUNITIES")).toBe(true);
    expect(emailTemplateSupportsCategory("DIGEST", "SECURITY")).toBe(false);
  });
});
