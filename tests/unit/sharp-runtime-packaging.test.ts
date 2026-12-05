import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

it("pins narrow Sharp traces and exercises the copied smoke in the standalone Alpine image", () => {
  const nextConfig = readFileSync(path.join(root, "next.config.ts"), "utf8");
  const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
  const workflow = readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
  const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string>; dependencies?: Record<string, string> };

  expect(packageJson.dependencies?.sharp).toMatch(/^\d+\.\d+\.\d+$/);
  expect(packageJson.scripts?.["media:sharp-smoke"]).toBe("node scripts/verify-sharp-runtime.mjs");
  expect(nextConfig).toMatch(/outputFileTracingIncludes/);
  expect(nextConfig).toMatch(/["']\/api\/uploads["']\s*:\s*\[["']\.\/node_modules\/sharp\/\*\*\/\*["']\]/);
  expect(nextConfig).toMatch(/["']\/api\/conversations\/\*\/attachments["']\s*:\s*\[["']\.\/node_modules\/sharp\/\*\*\/\*["']\]/);
  expect(dockerfile).toContain("/app/scripts/verify-sharp-runtime.mjs");
  expect(workflow).toContain("docker compose exec -T app node scripts/verify-sharp-runtime.mjs");
});
