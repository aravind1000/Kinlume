import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
// Exercise the exact copy resolved by Prisma's config loader, including the
// scoped override for GHSA-ggr8-5vv4-36mx, rather than a separate test dependency.
const configRequire = createRequire(require.resolve("@prisma/config"));
const { deepmerge, deepmergeInto } = configRequire("deepmerge-ts") as typeof import("deepmerge-ts");

describe("Prisma configuration dependency security", () => {
  it("handles the published recursive graph regression without stack exhaustion", () => {
    const left: { self?: unknown } = {};
    const right: { self?: unknown } = {};
    left.self = left;
    right.self = right;
    expect(() => deepmerge(left, right)).not.toThrow();
    expect(() => deepmergeInto(left, right)).not.toThrow();
  });

  it("preserves the nested plain-object merge contract used by Prisma", () => {
    expect(deepmerge({ migrations: { path: "prisma/migrations" } }, { migrations: { seed: "tsx scripts/demo-seed.ts" } })).toEqual({ migrations: { path: "prisma/migrations", seed: "tsx scripts/demo-seed.ts" } });
  });
});
