import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageJson = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const { guardedCommandPlan } = await import("../../scripts/test-environment.mjs");
const continuousIntegration = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const powershellVerification = readFileSync(new URL("../../scripts/verify.ps1", import.meta.url), "utf8");

describe("test runner isolation contract", () => {
  it("keeps focused and unit tests parallel while serializing shared-database integration files", () => {
    expect(packageJson.scripts.test).toBe("vitest run");
    expect(packageJson.scripts["test:unit"]).toBe("vitest run tests/unit tests/security --maxWorkers=4");
    expect(packageJson.scripts["test:unit"]).toContain("--maxWorkers=4");
    expect(packageJson.scripts["test:unit"]).not.toContain("file-parallelism");
    expect(packageJson.scripts["test:integration"]).toBe("vitest run tests/integration --no-file-parallelism");
  });

  it("orders the complete suite and routes every full verification entry point through it", () => {
    expect(packageJson.scripts["test:full"]).toBe("npm run test:unit && npm run test:integration");
    expect(packageJson.scripts.verify).toContain("node scripts/test-environment.mjs validate");
    expect(packageJson.scripts.verify).toContain("node scripts/test-environment.mjs test");
    expect(packageJson.scripts.verify).toContain("node scripts/test-environment.mjs build");
    expect(packageJson.scripts.verify).not.toMatch(/(?:^|&&\s*)npm test(?:\s*&&|$)/);
    expect(packageJson.scripts.verify).not.toContain("npm run db:validate");
    expect(guardedCommandPlan("test", { nodePath: "node", npmCli: "npm-cli.js" }).args).toEqual(["npm-cli.js", "run", "test:full"]);
    expect(guardedCommandPlan("validate", { nodePath: "node", npmCli: "npm-cli.js" }).args).toEqual(["npm-cli.js", "run", "db:validate"]);
    expect(continuousIntegration).toMatch(/^\s*- run: node scripts\/test-environment\.mjs test\s*$/m);
    expect(continuousIntegration).not.toMatch(/^\s*- run: npm test\s*$/m);
  });

  it("keeps PowerShell release verification behind the shared database guard", () => {
    expect(powershellVerification).toContain("$PSScriptRoot");
    expect(powershellVerification).toMatch(/Resolve-Path\s+-LiteralPath/);
    expect(powershellVerification).toMatch(/Push-Location\s+-LiteralPath\s+\$RepositoryRoot/);
    expect(powershellVerification).toMatch(/try\s*\{/);
    expect(powershellVerification).toMatch(/finally\s*\{\s*Pop-Location\s*\}/s);
    expect(powershellVerification).toMatch(/^\s*node scripts\/test-environment\.mjs validate\s*$/m);
    expect(powershellVerification).toMatch(/^\s*node scripts\/test-environment\.mjs test\s*$/m);
    expect(powershellVerification).toMatch(/^\s*node scripts\/test-environment\.mjs build\s*$/m);
    expect(powershellVerification).not.toMatch(/^\s*npm test\s*$/m);
    expect(powershellVerification).not.toMatch(/^\s*npm run db:validate\s*$/m);
  });

  it.skipIf(process.platform !== "win32")("runs every PowerShell verification child from the repository and restores a foreign caller location", () => {
    const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
    const foreignDirectory = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
    const verifyPath = fileURLToPath(new URL("../../scripts/verify.ps1", import.meta.url));
    const literal = (value) => `'${value.replaceAll("'", "''")}'`;
    const command = [
      "$ErrorActionPreference = 'Stop'",
      "$global:VerificationCalls = @()",
      "function node { $global:VerificationCalls += [pscustomobject]@{ command = 'node'; location = (Get-Location).Path; arguments = @($args) }; $global:LASTEXITCODE = 0 }",
      "function npm { $global:VerificationCalls += [pscustomobject]@{ command = 'npm'; location = (Get-Location).Path; arguments = @($args) }; $global:LASTEXITCODE = 0 }",
      `Set-Location -LiteralPath ${literal(foreignDirectory)}`,
      `& ${literal(verifyPath)}`,
      "$After = (Get-Location).Path",
      "[pscustomobject]@{ after = $After; calls = @($global:VerificationCalls) } | ConvertTo-Json -Depth 6 -Compress",
    ].join("; ");
    const child = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command], {
      encoding: "utf8",
    });
    expect(child.status, child.stderr).toBe(0);
    const jsonLine = child.stdout.trim().split(/\r?\n/).findLast((line) => line.startsWith("{"));
    const result = JSON.parse(jsonLine);
    expect(result.after.toLowerCase()).toBe(foreignDirectory.toLowerCase());
    expect(result.calls).toHaveLength(5);
    expect(result.calls.every((call) => call.location.toLowerCase() === repositoryRoot.toLowerCase())).toBe(true);
  });

  it("runs CI browser mutations only through bounded guarded actions and always reseeds last", () => {
    expect(continuousIntegration).toMatch(/^\s*run: node scripts\/test-environment\.mjs e2e\s*$/m);
    expect(continuousIntegration).toMatch(/^\s*run: node scripts\/test-environment\.mjs journeys\s*$/m);
    expect(continuousIntegration).not.toMatch(/^\s*run: npx playwright test\b/m);

    const finalReseed = continuousIntegration.match(/- name: Final deterministic reseed[\s\S]*?(?=\n\s{6}- name:|\n\s{2}\w|$)/)?.[0] ?? "";
    expect(finalReseed).toContain("if: always()");
    expect(finalReseed).toContain("run: node scripts/test-environment.mjs seed");

    const e2eIndex = continuousIntegration.indexOf("run: node scripts/test-environment.mjs e2e");
    const journeysIndex = continuousIntegration.indexOf("run: node scripts/test-environment.mjs journeys");
    const finalReseedIndex = continuousIntegration.indexOf("- name: Final deterministic reseed");
    expect(e2eIndex).toBeGreaterThan(-1);
    expect(journeysIndex).toBeGreaterThan(e2eIndex);
    expect(finalReseedIndex).toBeGreaterThan(journeysIndex);
  });
});
