import { describe, expect, it, vi } from "vitest";
import { verifyAI } from "../../scripts/verify-ai-provider";
import type { AIFallbackReason, AIProvider, StructuredGenerationRequest } from "@/ai/providers/provider";

function harness(options: { name?: string; fallbackReason?: AIFallbackReason; fallbackUsed?: boolean; error?: Error } = {}) {
  const generate = vi.fn();
  const provider: AIProvider = {
    name: options.name ?? "gemini",
    async generateStructured<T>(request: StructuredGenerationRequest<T>) {
      generate(request);
      return { data: request.schema.parse({ status: "ok" }), provider: this.name, model: "gemini-test-model", durationMs: 1, fallbackUsed: options.fallbackUsed ?? false, fallbackReason: options.fallbackReason };
    },
  };
  const load = vi.fn(async () => { if (options.error) throw options.error; return provider; });
  const write = vi.fn();
  return { generate, load, write, deps: { provider: load, write }, output: () => JSON.parse(String(write.mock.calls.at(-1)?.[0])) };
}

describe("AI integration verification command", () => {
  it.each([[], ["--help"], ["--unknown"], ["--send-test", "--unknown"]])("never initializes a provider without explicit, unambiguous send consent (%j)", async (...args: string[]) => {
    const test = harness();
    const code = await verifyAI(args, test.deps);
    expect(code).toBe(args.length === 0 || args[0] === "--help" ? 0 : 2);
    expect(test.load).not.toHaveBeenCalled();
    expect(test.output()).toMatchObject({ verified: false, code: "CONSENT_REQUIRED" });
    expect(test.output().message).toContain("may cost money");
  });

  it("never mistakes mock success for external integration verification", async () => {
    const test = harness({ name: "mock" });
    expect(await verifyAI(["--send-test"], test.deps)).toBe(2);
    expect(test.generate).not.toHaveBeenCalled();
    expect(test.output()).toMatchObject({ verified: false, code: "PROVIDER_UNSUPPORTED" });
  });

  it("sends only a bounded synthetic probe and reports a genuine provider result", async () => {
    const test = harness();
    expect(await verifyAI(["--send-test"], test.deps)).toBe(0);
    expect(test.generate).toHaveBeenCalledTimes(1);
    expect(test.generate.mock.calls[0]?.[0]).toMatchObject({ privateContent: false, promptVersion: "integration-probe-1", timeoutMs: 12_000 });
    expect(test.generate.mock.calls[0]?.[0].prompt).toContain("synthetic integration-test data");
    expect(test.output()).toMatchObject({ verified: true, fallbackUsed: false, code: "VERIFIED" });
  });

  it.each(["RATE_LIMITED", "AUTHORIZATION", "MODEL_UNAVAILABLE", "TIMEOUT", "NETWORK_ERROR", "BLOCKED_OR_INCOMPLETE", "INVALID_RESPONSE"] satisfies AIFallbackReason[])("explains fallback %s without claiming external success", async (fallbackReason) => {
    const test = harness({ fallbackReason, fallbackUsed: true });
    expect(await verifyAI(["--send-test"], test.deps)).toBe(1);
    expect(test.output()).toMatchObject({ verified: false, fallbackUsed: true, code: fallbackReason });
    expect(test.output().message).toContain("local fallback still works");
  });

  it("keeps compatibility with providers that do not supply a failure code", async () => {
    const test = harness({ fallbackUsed: true });
    expect(await verifyAI(["--send-test"], test.deps)).toBe(1);
    expect(test.output()).toMatchObject({ verified: false, code: "PROVIDER_FAILED" });
  });

  it("does not emit exception messages or secret configuration values", async () => {
    const test = harness({ error: new Error("secret-private-key-do-not-print") });
    expect(await verifyAI(["--send-test"], test.deps)).toBe(2);
    expect(test.output()).toMatchObject({ verified: false, code: "CONFIGURATION_INVALID" });
    expect(JSON.stringify(test.write.mock.calls)).not.toContain("secret-private-key-do-not-print");
  });
});
