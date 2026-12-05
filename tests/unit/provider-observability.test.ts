import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const telemetry = vi.hoisted(() => ({
  measurements: [] as Array<{
    name: string;
    attributes: Readonly<Record<string, unknown>>;
    threw: boolean;
  }>,
  signals: [] as Array<{
    name: string;
    attributes: Readonly<Record<string, unknown>>;
  }>,
}));

vi.mock("@/lib/observability", () => ({
  measureOperation: async <T>(
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const measurement = { name, attributes: { ...attributes }, threw: false };
    telemetry.measurements.push(measurement);
    try {
      return await operation();
    } catch (error) {
      measurement.threw = true;
      throw error;
    }
  },
  recordOperationSignal: (name: string, attributes: Readonly<Record<string, unknown>>) => {
    telemetry.signals.push({ name, attributes: { ...attributes } });
  },
}));

import { OpenAICompatibleProvider } from "@/ai/providers/openai-compatible";
import { resetEnvForTests } from "@/lib/config/env";
import { getEmailProvider } from "@/server/providers/email";
import { HttpModerationProvider } from "@/server/providers/moderation";
import { StripeCompatibleProvider } from "@/server/providers/payment";
import { S3CompatibleStorageProvider } from "@/server/providers/storage";

const sentinel = "private-sentinel@example.test/token/object-key/model";

function serializedTelemetry(): string {
  return JSON.stringify({ measurements: telemetry.measurements, signals: telemetry.signals });
}

beforeEach(() => {
  telemetry.measurements.length = 0;
  telemetry.signals.length = 0;
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("EMAIL_PROVIDER", "http");
  vi.stubEnv("EMAIL_API_KEY", `email-key-${sentinel}`);
  vi.stubEnv("EMAIL_FROM", "Kinlume <verify@nexion.example>");
  vi.stubEnv("PAYMENT_PROVIDER", "stripe-compatible");
  vi.stubEnv("PAYMENT_SECRET", `stripe-key-${sentinel}`);
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", "whsec_test_observability");
  vi.stubEnv("PAYMENT_PRICE_PRO", "price_pro");
  vi.stubEnv("PAYMENT_PRICE_ELITE", "price_elite");
  vi.stubEnv("PAYMENT_PRICE_BUSINESS", "price_business");
  resetEnvForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetEnvForTests();
});

describe("privacy-safe provider telemetry boundaries", () => {
  it("measures the complete AI parse and records fallback without prompt, model, or provider output", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      choices: [{ message: { content: JSON.stringify({ value: sentinel }) } }],
    })));
    const provider = new OpenAICompatibleProvider(`ai-key-${sentinel}`, "https://ai.example/v1", sentinel);

    await expect(provider.generateStructured({
      system: `system-${sentinel}`,
      prompt: `prompt-${sentinel}`,
      schemaName: "PrivateResult",
      privateContent: false,
      promptVersion: "v-private",
      schema: z.object({ value: z.string() }),
      fallback: () => ({ value: "fallback" }),
    })).resolves.toMatchObject({ data: { value: sentinel }, fallbackUsed: false });

    expect(telemetry.measurements).toEqual([{
      name: "provider.ai",
      attributes: { provider: "openai-compatible" },
      threw: false,
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });

  it("records a fixed AI fallback signal without provider response details", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(sentinel, { status: 429 }))
      .mockResolvedValueOnce(new Response(sentinel, { status: 429 })));
    const provider = new OpenAICompatibleProvider(`ai-key-${sentinel}`, "https://ai.example/v1", sentinel);

    await expect(provider.generateStructured({
      system: `system-${sentinel}`,
      prompt: `prompt-${sentinel}`,
      schemaName: "PrivateResult",
      privateContent: false,
      promptVersion: "v-private",
      schema: z.object({ value: z.string() }),
      fallback: () => ({ value: "safe-fallback" }),
    })).resolves.toMatchObject({ data: { value: "safe-fallback" }, fallbackUsed: true });

    expect(telemetry.signals).toEqual([{
      name: "provider.ai",
      attributes: { provider: "openai-compatible", outcome: "fallback", error: "rate_limited" },
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });

  it("keeps email response validation inside the measured boundary without recipient or body attributes", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 42, detail: sentinel })));

    await expect(getEmailProvider().send(
      { to: `recipient-${sentinel}`, subject: sentinel, text: sentinel },
      { idempotencyKey: "safe-idempotency-key", signal: new AbortController().signal },
    )).rejects.toMatchObject({ code: "INVALID_RESPONSE" });

    expect(telemetry.measurements).toEqual([{
      name: "provider.email",
      attributes: { provider: "http" },
      threw: true,
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });

  it("keeps payment response schema validation inside a fixed provider measurement", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      active: true,
      currency: "usd",
      unit_amount: sentinel,
      recurring: { interval: "month", interval_count: 1 },
    })));

    await expect(new StripeCompatibleProvider().getPrice("PRO")).rejects.toThrow();

    expect(telemetry.measurements).toEqual([{
      name: "provider.payment",
      attributes: { provider: "stripe-compatible" },
      threw: true,
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });

  it("measures storage response consumption and emits only provider and fixed action", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error(sentinel));
      },
    });
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200 })));
    const provider = new S3CompatibleStorageProvider({
      endpoint: "https://objects.example",
      bucket: "private-bucket",
      accessKey: `access-${sentinel}`,
      secretKey: `secret-${sentinel}`,
      region: "us-east-1",
    });

    await expect(provider.read("owner/11111111-1111-4111-8111-111111111111.png"))
      .rejects.toMatchObject({ code: "PROVIDER_ERROR" });

    expect(telemetry.measurements).toEqual([{
      name: "provider.storage",
      attributes: { provider: "s3", action: "read" },
      threw: true,
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });

  it("keeps moderation response decoding and schema validation inside the provider measurement", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      decision: "ALLOW",
      labels: [sentinel],
      confidence: 0.8,
    })));
    const provider = new HttpModerationProvider({
      endpoint: "https://moderation.example/check",
      apiKey: `moderation-key-${sentinel}`,
      model: sentinel,
    });

    await expect(provider.checkText(`message-${sentinel}`)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });

    expect(telemetry.measurements).toEqual([{
      name: "provider.moderation",
      attributes: { provider: "http" },
      threw: true,
    }]);
    expect(serializedTelemetry()).not.toContain(sentinel);
  });
});
