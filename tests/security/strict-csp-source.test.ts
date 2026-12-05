import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildContentSecurityPolicy } from "@/proxy";

const projectRoot = process.cwd();

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:jsx|tsx)$/u.test(entry.name) ? [path] : [];
  });
}

it("keeps React markup compatible with style-src-attr none", () => {
  const violations = sourceFiles(join(projectRoot, "src")).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return /\bstyle\s*=/u.test(source) ? [path] : [];
  });

  expect(violations).toEqual([]);
});

it("allows no raw script element without an explicit request nonce", () => {
  const violations = sourceFiles(join(projectRoot, "src")).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/<script\b[^>]*>/gu)]
      .filter(([element]) => !/\bnonce=/u.test(element))
      .map(([element]) => `${path}: ${element}`);
  });

  expect(violations).toEqual([]);
});

it("allows no raw style element without an explicit request nonce", () => {
  const violations = sourceFiles(join(projectRoot, "src")).flatMap((path) => {
    const source = readFileSync(path, "utf8");
    return [...source.matchAll(/<style\b[^>]*>/gu)]
      .filter(([element]) => !/\bnonce=/u.test(element))
      .map(([element]) => `${path}: ${element}`);
  });

  expect(violations).toEqual([]);
});

it("does not leave unsafe production CSP tokens in static configuration", () => {
  const nextConfig = readFileSync(join(projectRoot, "next.config.ts"), "utf8");

  expect(nextConfig).not.toContain("Content-Security-Policy");
  expect(nextConfig).not.toContain("unsafe-inline");
  // Inspect the emitted production policy, not the development-only exception
  // required by Next's developer toolbar and CSS hot reload.
  expect(buildContentSecurityPolicy("security-test-nonce", false)).not.toContain("unsafe-inline");
});
