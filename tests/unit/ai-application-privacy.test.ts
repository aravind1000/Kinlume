import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerAgentQuery, draftIntroduction, extractProfile } from "@/ai/services/nexus-ai";
import { resetEnvForTests } from "@/lib/config/env";
import { resetAIProviderForTests } from "@/ai/providers";

// These service probes do not supply a userId and must never use the database.
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

const person = (id: string, name: string) => ({ id, name, goals: ["Learn"], skills: ["Design"], needs: [], offers: [] });
const flows = [
  {
    name: "onboarding",
    run: () => extractProfile("I am a designer. I want to build a startup."),
    response: { headline: "Remote designer profile", goals: ["Build a startup"], skills: ["Design"], interests: [], needs: [], offers: [], intents: [] },
  },
  {
    name: "agent",
    run: () => answerAgentQuery("Find designers", [{ type: "person", id: "authorized-person", label: "Alex" }]),
    response: { answer: "Remote grounded answer", action: "SHOW_PEOPLE", entityIds: ["authorized-person"], sources: [{ type: "person", id: "authorized-person", label: "Alex" }], followUps: [] },
  },
  {
    name: "introduction",
    run: () => draftIntroduction(person("first", "Alex"), person("second", "Casey"), "you want to learn together."),
    response: { greeting: "Alex, meet Casey", introduction: "Remote introduction based on the supplied context", icebreakers: ["What are you learning?"] },
  },
];

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("AI_API_KEY", "synthetic-unit-test-key");
  vi.stubEnv("AI_BASE_URL", "https://provider.invalid/v1");
  vi.stubEnv("GEMINI_MODEL", "gemini-test-model");
});
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); resetEnvForTests(); resetAIProviderForTests();
});

describe.each(["gemini", "openai-compatible"])("%s default-private application requests", (provider) => {
  it.each(flows)("keeps $name context local even when privateContent was not explicitly set", async ({ run, response }) => {
    vi.stubEnv("AI_PROVIDER", provider);
    vi.stubEnv("AI_EXTERNAL_PRIVATE_CONTENT", "false");
    resetEnvForTests(); resetAIProviderForTests();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await run();
    expect(result).not.toEqual(response);
    expect(result).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(flows)("uses validated remote $name output only after explicit operator opt-in", async ({ run, response }) => {
    vi.stubEnv("AI_PROVIDER", provider);
    vi.stubEnv("AI_EXTERNAL_PRIVATE_CONTENT", "true");
    resetEnvForTests(); resetAIProviderForTests();
    const fetch = vi.fn(async () => Response.json(provider === "gemini"
      ? { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(response) }] } }] }
      : { choices: [{ message: { content: JSON.stringify(response) } }] }));
    vi.stubGlobal("fetch", fetch);
    expect(await run()).toEqual(response);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
