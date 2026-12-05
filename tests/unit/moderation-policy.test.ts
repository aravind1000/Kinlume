import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http/errors";
import {
  evaluateContent,
  evaluateImageContent,
  moderationSurfaces,
  type ModerationEvaluation,
} from "@/server/services/moderation-policy";
import { ModerationProviderError, type ModerationProvider } from "@/server/providers/moderation";

function provider(result: Partial<ModerationEvaluation> = {}): ModerationProvider {
  return {
    name: "test-provider",
    checkText: vi.fn().mockResolvedValue({
      decision: result.decision ?? "ALLOW",
      allowed: result.decision !== "HOLD",
      labels: result.labels ?? [],
      confidence: result.confidence ?? 0.91,
      provider: "test-provider",
      model: "test-model",
      providerRequestId: "req_123",
      durationMs: 11,
      attempts: 1,
    }),
    checkImage: vi.fn(),
  };
}

describe("moderation policy evaluation", () => {
  it("enumerates the launch UGC surfaces so new writers can be statically audited", () => {
    expect(moderationSurfaces).toEqual(expect.arrayContaining([
      "PROFILE",
      "CONNECTION_REQUEST",
      "ANONYMOUS_CONTEXT",
      "MESSAGE",
      "OPPORTUNITY",
      "OPPORTUNITY_APPLICATION",
      "CIRCLE_POST",
      "CIRCLE_COMMENT",
      "EVENT",
      "JOURNEY",
      "CONSTELLATION_MESSAGE",
      "CONSTELLATION_NOTES",
      "REPORT_DETAILS",
      "UPLOAD_METADATA",
    ]));
  });

  it("returns only keyed, bounded evidence metadata and never raw content", async () => {
    const raw = "Private message with a launch plan";
    const result = await evaluateContent({ actorId: "user_123", surface: "MESSAGE", content: raw, sourceId: "message_456" }, {
      provider: provider({ decision: "FLAG", labels: ["possible_spam"] }),
      hashSecret: "moderation-test-secret-that-is-long-enough",
    });

    expect(result).toMatchObject({
      actorId: "user_123",
      surface: "MESSAGE",
      sourceId: "message_456",
      decision: "FLAG",
      labels: ["possible_spam"],
      provider: "test-provider",
      model: "test-model",
      providerRequestId: "req_123",
      attempts: 1,
    });
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.contentHash).not.toBe(createHash("sha256").update(raw).digest("hex"));
    expect(JSON.stringify(result)).not.toContain(raw);
  });

  it("preserves HOLD for the commit layer instead of silently publishing", async () => {
    const result = await evaluateContent({ actorId: "user_123", surface: "PROFILE", content: "unsafe" }, {
      provider: provider({ decision: "HOLD", labels: ["unsafe"] }),
      hashSecret: "moderation-test-secret-that-is-long-enough",
    });
    expect(result.decision).toBe("HOLD");
  });

  it("maps provider failures to a generic retryable response without leaking input or credentials", async () => {
    const failing: ModerationProvider = {
      name: "test-provider",
      checkText: vi.fn().mockRejectedValue(new ModerationProviderError("UNAVAILABLE", true, "secret provider body")),
      checkImage: vi.fn(),
    };

    const error = await evaluateContent({ actorId: "user_123", surface: "MESSAGE", content: "private text" }, {
      provider: failing,
      hashSecret: "moderation-test-secret-that-is-long-enough",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, code: "PROVIDER_ERROR" });
    expect(JSON.stringify(error)).not.toMatch(/private text|secret provider body/i);
  });

  it("moderates only bounded sanitized WebP bytes and retains no image payload", async () => {
    const testProvider = provider();
    vi.mocked(testProvider.checkImage).mockResolvedValue({
      decision: "ALLOW",
      allowed: true,
      labels: [],
      confidence: 0.97,
      provider: "test-provider",
      model: "test-model",
      durationMs: 8,
      attempts: 1,
    });
    const bytes = Buffer.from([82, 73, 70, 70, 1, 2, 3, 4]);
    const result = await evaluateImageContent({ actorId: "user_123", surface: "PROFILE_AVATAR", bytes }, {
      provider: testProvider,
      hashSecret: "moderation-test-secret-that-is-long-enough",
    });
    expect(testProvider.checkImage).toHaveBeenCalledWith({ bytes, mimeType: "image/webp", surface: "PROFILE_AVATAR" });
    expect(result).toMatchObject({ surface: "PROFILE_AVATAR", decision: "ALLOW" });
    expect(JSON.stringify(result)).not.toContain(bytes.toString("base64"));
  });

  it("rejects empty and oversized content before calling the provider", async () => {
    const testProvider = provider();
    await expect(evaluateContent({ actorId: "user", surface: "MESSAGE", content: "" }, { provider: testProvider, hashSecret: "x".repeat(32) })).rejects.toMatchObject({ status: 400 });
    await expect(evaluateContent({ actorId: "user", surface: "MESSAGE", content: "x".repeat(65_537) }, { provider: testProvider, hashSecret: "x".repeat(32) })).rejects.toMatchObject({ status: 400 });
    expect(testProvider.checkText).not.toHaveBeenCalled();
  });
});
