import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  // Tests receive only explicit process environment values. Never load a
  // developer's .env file into test workers, where it could be logged or used
  // by a destructive integration fixture accidentally.
  envDir: false,
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }
  },
  test: {
    environment: "node",
    globals: true,
    exclude: ["tests/e2e/**", "node_modules/**", ".next/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/{unit,security}/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
          // Synthetic route requests use this origin, independently of the
          // guarded browser server or any inherited deployment configuration.
          env: {
            NEXTAUTH_URL: "http://localhost:3000",
            NEXT_PUBLIC_APP_URL: "http://localhost:3000",
            TRUST_PROXY_MODE: "none",
          },
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
        },
      },
    ],
    coverage: { reporter: ["text", "html"] }
  }
});
