import { describe, expect, it } from "vitest";
import {
  EMAIL_TEMPLATE_KEYS,
  renderEmailTemplate,
  validateEmailTemplateRequest,
  type EmailTemplateKey,
} from "@/server/email/templates";

const fixtures: Record<EmailTemplateKey, Record<string, unknown>> = {
  EMAIL_VERIFICATION: { token: "verification-token-1234567890" },
  PASSWORD_RESET: { token: "password-reset-token-1234567890" },
  CONNECTION_REQUEST: { actorName: "Ari Builder" },
  CONNECTION_ACCEPTED: { actorName: "Sam Designer" },
  REFERRAL_INVITATION: { inviterName: "Mira Founder", referralCode: "MIRA-1234" },
  OPPORTUNITY_MATCH: { opportunityId: "opportunity-1", opportunityTitle: "Distributed systems advisor" },
  EVENT_REMINDER: { eventId: "event-1", eventTitle: "Responsible AI roundtable", startsAt: "2026-10-05T10:30:00.000Z", timezone: "Asia/Kolkata" },
  MODERATION_NOTICE: { title: "Account safety update", message: "Review the latest account safety action.", actionPath: "/settings?tab=safety" },
  DIGEST: { heading: "Your Kinlume connections", items: [{ title: "A useful introduction", actionPath: "/connections" }] },
};

describe("versioned email templates", () => {
  it("validates every supported v1 request as a strict discriminated union", () => {
    expect(EMAIL_TEMPLATE_KEYS).toHaveLength(9);
    for (const templateKey of EMAIL_TEMPLATE_KEYS) {
      expect(validateEmailTemplateRequest({ templateKey, templateVersion: 1, data: fixtures[templateKey] })).toEqual({
        templateKey,
        templateVersion: 1,
        data: fixtures[templateKey],
      });
    }
  });

  it.each([
    { templateKey: "UNKNOWN", templateVersion: 1, data: {} },
    { templateKey: "EMAIL_VERIFICATION", templateVersion: 2, data: fixtures.EMAIL_VERIFICATION },
    { templateKey: "EMAIL_VERIFICATION", templateVersion: 1, data: { ...fixtures.EMAIL_VERIFICATION, subject: "Injected" } },
    { templateKey: "MODERATION_NOTICE", templateVersion: 1, data: { ...fixtures.MODERATION_NOTICE, actionPath: "https://attacker.example" } },
  ])("rejects unknown versions, unknown keys, extra fields, and external action URLs", (request) => {
    expect(() => validateEmailTemplateRequest(request)).toThrow();
  });

  it("HTML-escapes every dynamic field while retaining readable plain text", () => {
    const request = validateEmailTemplateRequest({
      templateKey: "MODERATION_NOTICE",
      templateVersion: 1,
      data: {
        title: "Review <script>alert('x')</script> & continue",
        message: "A <b>private</b> update & next steps",
        actionPath: "/settings?tab=safety&source=email",
      },
    });
    const message = renderEmailTemplate(request, { appOrigin: "https://nexion.example" });

    expect(message.html).toContain("Review &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; continue");
    expect(message.html).toContain("A &lt;b&gt;private&lt;/b&gt; update &amp; next steps");
    expect(message.html).toContain("https://nexion.example/settings?tab=safety&amp;source=email");
    expect(message.html).not.toContain("<script>");
    expect(message.text).toContain("Review <script>alert('x')</script> & continue");
  });

  it("keeps the v1 verification rendering compatible and token-safe in URLs", () => {
    const request = validateEmailTemplateRequest({
      templateKey: "EMAIL_VERIFICATION",
      templateVersion: 1,
      data: { token: "opaque/token+with spaces=" },
    });
    const message = renderEmailTemplate(request, { appOrigin: "https://nexion.example" });

    expect(message.subject).toBe("Verify your Kinlume email");
    expect(message.text).toBe("Welcome to Kinlume. Verify your email: https://nexion.example/verify-email?token=opaque%2Ftoken%2Bwith+spaces%3D");
    expect(message.html).toContain("https://nexion.example/verify-email?token=opaque%2Ftoken%2Bwith+spaces%3D");
    expect(message.tags).toEqual(["email-verification"]);
  });

  it("renders every supported template with nonempty text, escaped HTML, and fixed tags", () => {
    for (const templateKey of EMAIL_TEMPLATE_KEYS) {
      const rendered = renderEmailTemplate(
        validateEmailTemplateRequest({ templateKey, templateVersion: 1, data: fixtures[templateKey] }),
        { appOrigin: "https://nexion.example" },
      );
      expect(rendered.subject.trim()).not.toBe("");
      expect(rendered.text.trim()).not.toBe("");
      expect(rendered.html?.trim()).not.toBe("");
      expect(rendered.tags).toHaveLength(1);
    }
  });
});
