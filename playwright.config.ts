import { defineConfig, devices } from "@playwright/test";
import { trustedBrowserHeaders } from "./tests/e2e/support/request-trust";

const baseURL = process.env.NEXUS_E2E_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000";
const productionServer = process.env.NEXUS_E2E_PRODUCTION === "1";
const externallySupervised = process.env.NEXUS_E2E_EXTERNAL_SERVER === "1";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    ...(process.env.TRUST_PROXY_MODE === "single" ? { extraHTTPHeaders: trustedBrowserHeaders("198.51.100.1", baseURL) } : {}),
    trace: "on-first-retry"
  },
  webServer: externallySupervised ? undefined : {
    command: productionServer ? "node scripts/start-production.mjs" : "node node_modules/next/dist/bin/next dev",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    ...(process.platform === "win32" ? {} : { gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 } }),
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } }
  ]
});
