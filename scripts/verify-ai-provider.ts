import { loadEnvConfig } from "@next/env";
import { z } from "zod";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AIFallbackReason, AIProvider } from "../src/ai/providers/provider";

const failureHelp: Record<AIFallbackReason, string> = {
  PRIVATE_CONTENT_DISABLED: "Private content is disabled. This probe uses synthetic data only; no privacy setting needs to be changed.",
  AUTHORIZATION: "Google rejected access. Check the server-side API key, API restrictions and project access.",
  MODEL_UNAVAILABLE: "The selected model was not found. Set GEMINI_MODEL to an available structured-output model for your project.",
  RATE_LIMITED: "Google rate-limited this probe. Check your project's quota and billing status; wait before retrying.",
  TIMEOUT: "Generation exceeded the bounded deadline. Check network access and model latency, then retry later.",
  CANCELLED: "The probe was cancelled before it completed.",
  NETWORK_ERROR: "The provider could not be reached. Check outbound HTTPS access to generativelanguage.googleapis.com.",
  PROVIDER_UNAVAILABLE: "The provider is temporarily unavailable. Check its service status and retry later.",
  INVALID_REQUEST: "The provider could not use the request. Check that the selected model supports structured JSON output.",
  INPUT_TOO_LARGE: "The probe exceeded the provider request-size limit.",
  RESPONSE_TOO_LARGE: "The provider returned an oversized response and it was safely discarded.",
  BLOCKED_OR_INCOMPLETE: "The provider blocked or did not complete generation. No partial answer was accepted.",
  INVALID_RESPONSE: "The provider response did not match the required schema. No unvalidated answer was accepted.",
};

type Dependencies = { provider: () => Promise<AIProvider>; write: (line: string) => void };
const dependencies: Dependencies = {
  provider: async () => {
    Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? "development" });
    loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production", { info() {}, error() {} });
    const { getAIProvider } = await import("../src/ai/providers");
    return getAIProvider();
  },
  write: (line) => process.stdout.write(`${line}\n`),
};

/** One tiny synthetic probe with bounded transport retries. Never sends app data. */
export async function verifyAI(args: readonly string[], deps = dependencies): Promise<number> {
  if (args.length !== 1 || args[0] !== "--send-test") {
    deps.write(JSON.stringify({ task: "ai.verify", verified: false, code: "CONSENT_REQUIRED", message: "Run npm run ai:verify -- --send-test to send one synthetic probe (up to three transport attempts). It consumes provider quota and may cost money on a billed account. No application data is sent." }));
    return args.length === 0 || args[0] === "--help" ? 0 : 2;
  }
  try {
    const provider = await deps.provider();
    if (provider.name === "mock") {
      deps.write(JSON.stringify({ task: "ai.verify", verified: false, code: "PROVIDER_UNSUPPORTED", message: "Configure AI_PROVIDER=gemini and AI_API_KEY before testing an external provider." }));
      return 2;
    }
    const result = await provider.generateStructured({
      schemaName: "IntegrationProbe", schema: z.object({ status: z.literal("ok") }),
      system: "Return the JSON object requested by the user.", prompt: 'Return exactly {"status":"ok"}. This is synthetic integration-test data.',
      promptVersion: "integration-probe-1", privateContent: false, timeoutMs: 12_000,
      fallback: () => ({ status: "ok" as const }),
    });
    const reason = result.fallbackReason && Object.hasOwn(failureHelp, result.fallbackReason) ? result.fallbackReason : undefined;
    deps.write(JSON.stringify({ task: "ai.verify", verified: !result.fallbackUsed, provider: result.provider, model: result.model, fallbackUsed: result.fallbackUsed, code: result.fallbackUsed ? reason ?? "PROVIDER_FAILED" : "VERIFIED", message: result.fallbackUsed ? `${reason ? failureHelp[reason] : "External generation failed. Check key access, model availability, quota and network access."} The local fallback still works.` : "Structured generation verified with synthetic data. This does not authorize private user content." }));
    return result.fallbackUsed ? 1 : 0;
  } catch {
    deps.write(JSON.stringify({ task: "ai.verify", verified: false, code: "CONFIGURATION_INVALID", message: "Check the selected AI provider, model and server configuration. Secrets are not included in this output." }));
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void verifyAI(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
