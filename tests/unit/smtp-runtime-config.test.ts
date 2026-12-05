import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeOperationAttributes } from "@/lib/observability/registry";

const runtime = vi.hoisted(() => ({
  environment: {
    NODE_ENV: "production",
    LOG_LEVEL: "info",
    AI_PROVIDER: "openai-compatible",
    EMAIL_PROVIDER: "http",
    PAYMENT_PROVIDER: "stripe-compatible",
    STORAGE_PROVIDER: "s3",
    RATE_LIMIT_PROVIDER: "database",
  },
  info: vi.fn(),
  warn: vi.fn(),
  initialize: vi.fn(),
  shutdown: vi.fn(),
}));

vi.mock("@/lib/config/env", () => ({ getEnv: () => runtime.environment }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: runtime.info, warn: runtime.warn } }));
vi.mock("@/lib/observability", () => ({ initializeTelemetry: runtime.initialize, shutdownTelemetry: runtime.shutdown }));

import { registerNodeRuntime } from "@/instrumentation-node";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PHASE", "");
  runtime.environment.EMAIL_PROVIDER = "http";
  // Runtime initialization is exercised without installing process handlers
  // or connecting to telemetry, mail providers, or application databases.
  vi.spyOn(process, "once").mockReturnValue(process);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("SMTP runtime integration", () => {
  it.each(["http", "smtp"])("does not classify configured %s email as a development provider", (provider) => {
    runtime.environment.EMAIL_PROVIDER = provider;
    registerNodeRuntime();
    expect(runtime.initialize).toHaveBeenCalledOnce();
    expect(runtime.info).toHaveBeenCalledWith("runtime.config.valid", { environment: "production", logLevel: "info" });
    expect(runtime.warn).not.toHaveBeenCalled();
  });

  it.each(["console", "capture"])("still warns when %s mail is used in a production-mode evaluation", (provider) => {
    runtime.environment.EMAIL_PROVIDER = provider;
    registerNodeRuntime();
    expect(runtime.warn).toHaveBeenCalledExactlyOnceWith("runtime.config.insecure_provider_override", { providers: ["email"] });
  });

  it("allows only the fixed SMTP telemetry attribute, not hostnames or transport credentials", () => {
    expect(sanitizeOperationAttributes("provider.email", {
      provider: "smtp", outcome: "success", hostname: "smtp.example.invalid", user: "private@example.invalid", password: "not-a-real-secret",
    })).toEqual({ provider: "smtp", outcome: "success" });
    expect(sanitizeOperationAttributes("provider.email", { provider: "smtp.example.invalid" })).toEqual({ provider: "unknown" });
  });

  it("forwards the selected SMTP environment through the shared Compose app and worker configuration", () => {
    const compose = readFileSync("docker-compose.yml", "utf8");
    const shared = compose.split(/^services:/m)[0]!;
    for (const line of [
      "  EMAIL_PROVIDER: ${EMAIL_PROVIDER:-console}",
      "  SMTP_HOST: ${SMTP_HOST:-smtp.gmail.com}",
      "  SMTP_PORT: ${SMTP_PORT:-587}",
      "  SMTP_USER: ${SMTP_USER:-}",
      "  SMTP_PASSWORD: ${SMTP_PASSWORD:-}",
      "  SMTP_TIMEOUT_MS: ${SMTP_TIMEOUT_MS:-8000}",
    ]) expect(shared).toContain(line);
    const services = compose.split(/^services:/m)[1]!;
    const emailWorker = services.split(/^  email-worker:\r?$/m)[1]?.split(/^  [a-z][a-z-]*:\r?$/m)[0];
    expect(emailWorker).toContain("<<: *app-environment");
    expect(emailWorker).toContain('"email:work"');
    expect(emailWorker).toContain("restart: unless-stopped");
    const scripts = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(scripts.scripts["email:work"]).toBe("tsx scripts/deliver-email.ts --watch");
    expect(services).toMatch(/^  app:[\s\S]*?^\s+environment: \*app-environment\r?$/m);
  });

  const localWorker = ".nexus-data/runtime/messaging-local-workers.ps1";
  it.skipIf(!existsSync(localWorker))("does not force console email in the optional local worker helper", () => {
    // This generated, git-ignored workstation helper need not exist in CI.
    // If present, it must inherit mail configuration without overriding it.
    const source = readFileSync(localWorker, "utf8");
    expect(source).not.toMatch(/\$env:EMAIL_PROVIDER\s*=/i);
    expect(source).toContain("scripts/deliver-email.ts");
    expect(source).toContain("$owner.StartTime.ToUniversalTime().Ticks -eq $AppOwnerStartTicks");
  });
});
