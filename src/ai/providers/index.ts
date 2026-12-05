import { getEnv } from "@/lib/config/env";
import type { AIProvider } from "./provider";
import { MockAIProvider } from "./mock";
import { OpenAICompatibleProvider } from "./openai-compatible";
import { GeminiProvider } from "./gemini";

let cachedProvider: AIProvider | undefined;

export function getAIProvider(): AIProvider {
  if (cachedProvider) return cachedProvider;
  const env = getEnv();
  cachedProvider =
    env.AI_PROVIDER === "gemini" && env.AI_API_KEY
      ? new GeminiProvider(env.AI_API_KEY, env.GEMINI_MODEL)
      : env.AI_PROVIDER === "openai-compatible" && env.AI_API_KEY
      ? new OpenAICompatibleProvider(env.AI_API_KEY)
      : new MockAIProvider();
  return cachedProvider;
}

export function resetAIProviderForTests(): void { cachedProvider = undefined; }
