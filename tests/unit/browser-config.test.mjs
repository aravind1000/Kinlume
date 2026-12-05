import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("Playwright server ownership", () => {
  it("omits Playwright's webServer when the bounded supervisor owns it", async () => {
    vi.stubEnv("NEXUS_E2E_EXTERNAL_SERVER", "1");
    vi.resetModules();
    const { default: config } = await import("../../playwright.config.ts");
    expect(config.webServer).toBeUndefined();
  });

  it("does not request unsupported graceful SIGTERM on Windows", async () => {
    vi.stubEnv("NEXUS_E2E_EXTERNAL_SERVER", "0");
    vi.resetModules();
    const { default: config } = await import("../../playwright.config.ts");
    if (process.platform === "win32") expect(config.webServer.gracefulShutdown).toBeUndefined();
  });

  it("gives browser pages and request fixtures complete headers in guarded single-edge mode", async () => {
    vi.stubEnv("TRUST_PROXY_MODE", "single");
    vi.stubEnv("NEXUS_E2E_APP_URL", "http://localhost:3100");
    const { default: config } = await import("../../playwright.config.ts");
    expect(config.use.extraHTTPHeaders).toMatchObject({
      "x-forwarded-for": "198.51.100.1",
      "x-real-ip": "198.51.100.1",
      "x-forwarded-host": "localhost:3100",
      "x-forwarded-proto": "http",
      "x-request-id": expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    });
  });

  it("leaves ordinary direct browser runs without synthetic edge headers", async () => {
    vi.stubEnv("TRUST_PROXY_MODE", "none");
    const { default: config } = await import("../../playwright.config.ts");
    expect(config.use.extraHTTPHeaders).toBeUndefined();
  });
});
