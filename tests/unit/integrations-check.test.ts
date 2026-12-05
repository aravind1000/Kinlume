import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { checkIntegrations } from "../../scripts/check-integrations";

function run(args: string[] = [], extra: Partial<NodeJS.ProcessEnv> = {}) {
  const write = vi.fn();
  const source: NodeJS.ProcessEnv = { NODE_ENV: "development", ...extra };
  const code = checkIntegrations(args, { environment: () => source, write });
  return { code, output: JSON.parse(write.mock.calls[0]![0] as string), source };
}

describe("offline integration configuration check", () => {
  it("describes local defaults without claiming live readiness", () => {
    const { code, output } = run();
    expect(code).toBe(0);
    expect(output).toMatchObject({ code: "CONFIGURATION_VALID", productionReady: false, externalServicesVerified: false, appLinks: "LOCAL_COMPUTER_ONLY" });
    expect(output.localProviders).toEqual(["email", "payments", "ai", "storage", "moderation"]);
  });
  it("validates production without mutating the supplied environment", () => {
    const result = run(["--production"]);
    expect(result.code).toBe(2);
    expect(result.source.NODE_ENV).toBe("development");
    expect(result.output.fields).toContain("DATABASE_URL");
  });
  it("returns setting names and never credential values", () => {
    const secret = "sensitive-provider-string-never-print";
    const result = run([], { EMAIL_PROVIDER: "smtp", SMTP_PASSWORD: secret });
    expect(result.code).toBe(2);
    expect(result.output.fields).toContain("SMTP_USER");
    expect(JSON.stringify(result.output)).not.toContain(secret);
  });
  it("reports missing payment mappings without any gateway request", () => {
    const result = run([], { PAYMENT_PROVIDER: "razorpay" });
    expect(result.code).toBe(2);
    expect(result.output.fields).toContain("PAYMENT_PRICE_BUSINESS");
  });
  it("never mistakes rejected enum input for a diagnostic field", () => {
    const result = run([], { AI_PROVIDER: "SENTINEL_SECRET: private-value" });
    expect(result.code).toBe(2);
    expect(result.output.fields).toEqual(["AI_PROVIDER"]);
    expect(JSON.stringify(result.output)).not.toContain("SENTINEL_SECRET");
    expect(JSON.stringify(result.output)).not.toContain("private-value");
  });
  it("recognizes Gemini configuration while keeping private-content consent explicit", () => {
    const result = run([], { AI_PROVIDER: "gemini", AI_API_KEY: "fake-unit-test-key" });
    expect(result.code).toBe(0);
    expect(result.output.providers.ai).toBe("gemini");
    expect(result.output.warnings.join(" ")).toContain("Private-content");
    expect(JSON.stringify(result.output)).not.toContain("fake-unit-test-key");
  });
  it.each([["--send-test"], ["--production", "--production"], ["--apply"]].map((args) => ({ args })))("rejects unsupported mutation flags $args", ({ args }) => {
    expect(run(args).code).toBe(2);
  });
  it("does not load settings for help", () => {
    const environment = vi.fn(() => { throw new Error("must not load"); });
    expect(checkIntegrations(["--help"], { environment, write: vi.fn() })).toBe(0);
    expect(environment).not.toHaveBeenCalled();
  });
  it("sanitizes environment loading failures", () => {
    const write = vi.fn();
    expect(checkIntegrations([], { environment: () => { throw new Error("private-file-value"); }, write })).toBe(2);
    expect(write.mock.calls[0]![0]).not.toContain("private-file-value");
  });
  it("keeps the single environment file out of source control and container build contexts", () => {
    const ignored = readFileSync(new URL("../../.gitignore", import.meta.url), "utf8").split(/\r?\n/u);
    const dockerIgnored = readFileSync(new URL("../../.dockerignore", import.meta.url), "utf8").split(/\r?\n/u);
    expect(ignored).toContain(".env*");
    expect(ignored.filter((line) => line.startsWith("!.env"))).toEqual([]);
    expect(dockerIgnored).toContain(".env");
    expect(dockerIgnored).toContain(".env.*");
  });
});
