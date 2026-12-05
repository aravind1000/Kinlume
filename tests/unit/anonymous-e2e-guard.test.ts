import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  isAnonymousMutationSupervisorOwned,
  isSafeAnonymousMutationDatabaseUrl,
} from "../e2e/support/anonymous";

describe("anonymous browser mutation database guard", () => {
  it("guards both legal recovery fixtures before any database setup", () => {
    const source = readFileSync("tests/e2e/launch-legal-access.spec.ts", "utf8");
    expect(source).toContain('import { assertAnonymousMutationEnvironment } from "./support/anonymous";');
    const fixtureBodies = source.split(/\n\s*test\("/u).slice(1);
    expect(fixtureBodies).toHaveLength(2);
    for (const body of fixtureBodies) {
      expect(body).toMatch(/async\s*\(\{ page \}, testInfo\)\s*=>\s*\{\s*assertAnonymousMutationEnvironment\(testInfo\);/u);
      expect(body.indexOf("assertAnonymousMutationEnvironment(testInfo)")).toBeLessThan(body.indexOf("new PrismaClient("));
    }
  });

  it("requires the wrapper-owned external-server marker", () => {
    expect(isAnonymousMutationSupervisorOwned("1")).toBe(true);
    expect(isAnonymousMutationSupervisorOwned(undefined)).toBe(false);
    expect(isAnonymousMutationSupervisorOwned("0")).toBe(false);
    expect(isAnonymousMutationSupervisorOwned("true")).toBe(false);
  });

  it.each([
    "postgresql://tester:secret@127.0.0.1:55432/nexus_test",
    "postgres://tester:secret@localhost/nexus_test?schema=public",
    "postgresql://tester:secret@[::1]:55432/nexus_test",
  ])("accepts only the wrapper's disposable PostgreSQL forms: %s", (value) => {
    expect(isSafeAnonymousMutationDatabaseUrl(value)).toBe(true);
  });

  it.each([
    "https://tester:secret@127.0.0.1:55432/nexus_test",
    "postgresql://tester:secret@db.example:55432/nexus_test",
    "postgresql://tester:secret@127.0.0.1:55432/nexus",
    "postgresql://tester:secret@127.0.0.1:55432/nexus_test/",
    "postgresql://tester:secret@127.0.0.1:55432/nexus_test?host=db.example",
    "postgresql://tester:secret@127.0.0.1:55432/nexus_test?schema=private",
    "postgresql://tester:secret@127.0.0.1:55432/nexus_test?schema=public&schema=public",
  ])("rejects protocol, host, database, socket, and query overrides: %s", (value) => {
    expect(isSafeAnonymousMutationDatabaseUrl(value)).toBe(false);
  });
});
