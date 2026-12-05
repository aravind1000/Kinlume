import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("public readiness response contract", () => {
  it.each([
    "src/app/api/health/route.ts",
    "src/app/api/health/ready/route.ts",
  ])("exposes only stable status, release version, and component checks from %s", async (relativePath) => {
    const source = await readFile(path.join(process.cwd(), relativePath), "utf8");

    expect(source).toContain("releaseVersion: readiness.releaseVersion");
    expect(source).toContain("checks: readiness.checks");
    expect(source).not.toContain("timestamp:");
    expect(source).not.toMatch(/error\.message|DATABASE_URL|migrationRows|legalDocuments|plans\b/);
    expect(source).toContain('"Cache-Control": "no-store, max-age=0"');
  });
});
