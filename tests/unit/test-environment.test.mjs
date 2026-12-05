import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptUrl = new URL("../../scripts/test-environment.mjs", import.meta.url);
const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const sentinel = "test-only-sentinel-password-7b2c";
const validUrl = `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?schema=public`;

async function helpers() {
  return import(scriptUrl.href);
}

const temporaryRoots = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryApplicationRoot() {
  const root = mkdtempSync(join(process.cwd(), ".nexion-artifact-test-"));
  temporaryRoots.push(root);
  return root;
}

describe("guarded test database selection", () => {
  it("uses an owned process value without invoking the .env reader", async () => {
    const { resolveTestDatabase } = await helpers();
    const selected = resolveTestDatabase({ NEXUS_TEST_DATABASE_URL: validUrl }, () => {
      throw new Error("The .env reader must not run");
    });
    expect(selected).toEqual({ testUrl: validUrl, local: {} });
  });

  it("rejects an explicitly empty value without invoking the .env reader", async () => {
    const { resolveTestDatabase } = await helpers();
    expect(() => resolveTestDatabase({ NEXUS_TEST_DATABASE_URL: "" }, () => {
      throw new Error("The .env reader must not run");
    })).toThrow("NEXUS_TEST_DATABASE_URL must name the disposable nexus_test database.");
  });

  it.each([
    `https://tester:${sentinel}@127.0.0.1:55432/nexus_test`,
    `postgresql://tester:${sentinel}@db.example:55432/nexus_test`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test/`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/%6eexus_test`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?host=db.example`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?%68ost=db.example`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?host=127.0.0.1&host=db.example`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?host=`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?schema=public&host=db.example`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?schema=public&schema=public`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?schema=`,
    `postgresql://tester:${sentinel}@127.0.0.1:55432/nexus_test?schema=private`,
    "not a URL with a secret",
  ])("rejects an unsafe target without revealing its URL: %s", async (target) => {
    const { validateTestDatabaseUrl } = await helpers();
    let message = "";
    try {
      validateTestDatabaseUrl(target);
    } catch (error) {
      message = error.message;
    }
    expect(message).toBe("Local verification requires a loopback PostgreSQL database named nexus_test.");
    expect(message).not.toContain(sentinel);
    expect(message).not.toContain(target);
  });

  it.each([
    `postgres://tester:${sentinel}@localhost/nexus_test`,
    `postgresql://tester:${sentinel}@[::1]:55432/nexus_test`,
    validUrl,
  ])("accepts a loopback nexus_test target with no query or schema=public", async (target) => {
    const { validateTestDatabaseUrl } = await helpers();
    expect(validateTestDatabaseUrl(target).pathname).toBe("/nexus_test");
  });

  it("uses the injected .env fallback only when the process value is absent", async () => {
    const { resolveTestDatabase } = await helpers();
    const local = { NEXUS_TEST_DATABASE_URL: validUrl, EMAIL_PROVIDER: "capture" };
    expect(resolveTestDatabase({}, () => local)).toEqual({ testUrl: validUrl, local });
  });

  it("runs fixed guarded actions through Node argv without a shell", async () => {
    const { guardedCommandPlan } = await helpers();
    expect(typeof guardedCommandPlan).toBe("function");
    const options = { nodePath: "C:/node/node.exe", npmCli: "C:/node/node_modules/npm/bin/npm-cli.js", root: "D:/nexus" };
    expect(guardedCommandPlan("validate", options)).toEqual({ file: options.nodePath, args: [options.npmCli, "run", "db:validate"] });
    expect(guardedCommandPlan("reset", options)).toEqual({ file: options.nodePath, args: ["D:/nexus/node_modules/prisma/build/index.js", "migrate", "reset", "--force", "--skip-seed"] });
    expect(guardedCommandPlan("migrations", options)).toEqual({ file: options.nodePath, args: ["D:/nexus/scripts/migration-rehearsal.mjs"] });
    expect(guardedCommandPlan("test", options)).toEqual({ file: options.nodePath, args: [options.npmCli, "run", "test:full"] });
    expect(guardedCommandPlan("e2e", options)).toEqual({ file: options.nodePath, args: ["D:/nexus/scripts/browser-harness.mjs", "e2e", "--workers=1", "--retries=0", "--reporter=line"] });
    expect(guardedCommandPlan("journeys", options)).toEqual({ file: options.nodePath, args: ["D:/nexus/scripts/browser-harness.mjs", "journeys"] });
    expect(() => guardedCommandPlan("journeys --grep skip", options)).toThrow(/Choose|action/);
  });

  it("builds a fixed release environment for process-tree and migration safety gates", async () => {
    const { createGuardedEnvironment } = await helpers();
    const base = { INHERITED: "kept", NEXUS_TEST_PROCESS_TREE: "host-value", NEXUS_MIGRATION_WRITERS_DRAINED: "host-value" };
    const local = { EMAIL_PROVIDER: "console", RATE_LIMIT_PROVIDER: "memory" };

    const tests = createGuardedEnvironment({ processEnvironment: base, local, testUrl: validUrl, action: "test" });
    expect(tests).toMatchObject({
      INHERITED: "kept",
      DATABASE_URL: validUrl,
      NEXUS_TEST_DATABASE_URL: validUrl,
      EMAIL_PROVIDER: "capture",
      EMAIL_QUEUE_KEY_ID: "nexus-test-email-key",
      EMAIL_QUEUE_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
      EMAIL_QUEUE_DECRYPTION_KEYS: "{}",
      RATE_LIMIT_PROVIDER: "database",
      NEXUS_TEST_PROCESS_TREE: "1",
      NEXUS_MIGRATION_WRITERS_DRAINED: "0",
    });

    const migrations = createGuardedEnvironment({ processEnvironment: base, local, testUrl: validUrl, action: "migrations" });
    expect(migrations.NEXUS_TEST_PROCESS_TREE).toBe("0");
    expect(migrations.NEXUS_MIGRATION_WRITERS_DRAINED).toBe("1");

    const browser = createGuardedEnvironment({ processEnvironment: base, local, testUrl: validUrl, action: "e2e" });
    expect(browser.NEXUS_TEST_PROCESS_TREE).toBe("0");
    expect(browser.NEXUS_MIGRATION_WRITERS_DRAINED).toBe("0");
  });

  it.each(["e2e", "journeys"])("enables single-edge simulation only for guarded browser action %s", async (action) => {
    const { createGuardedEnvironment } = await helpers();
    const environment = createGuardedEnvironment({
      processEnvironment: {}, local: { TRUST_PROXY_MODE: "none" }, testUrl: validUrl, action,
    });
    expect(environment.TRUST_PROXY_MODE).toBe("single");
    expect(environment.NEXTAUTH_URL).toBe("http://localhost:3100");
    expect(environment.NEXT_PUBLIC_APP_URL).toBe(environment.NEXTAUTH_URL);
  });

  it.each(["test", "build"])("preserves caller proxy trust for non-browser action %s", async (action) => {
    const { createGuardedEnvironment } = await helpers();
    for (const mode of ["none", "single"]) {
      const environment = createGuardedEnvironment({
        processEnvironment: { TRUST_PROXY_MODE: mode }, local: {}, testUrl: validUrl, action,
      });
      expect(environment.TRUST_PROXY_MODE).toBe(mode);
    }
  });

  it("rejects forwarded arguments for the guarded non-mutating validation action", () => {
    const child = spawnSync(process.execPath, [fileURLToPath(scriptUrl), "validate", "--schema=other.prisma"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: validUrl },
    });
    expect(child.status).not.toBe(0);
    expect(`${child.stdout}${child.stderr}`).toContain("Choose one fixed action");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(validUrl);
  });

  it("rejects forwarded arguments for the guarded migration rehearsal", () => {
    const child = spawnSync(process.execPath, [fileURLToPath(scriptUrl), "migrations", "--force"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: validUrl },
    });
    expect(child.status).not.toBe(0);
    expect(`${child.stdout}${child.stderr}`).toContain("Choose one fixed action");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(validUrl);
  });

  it("runs inspect from a child process with an explicit URL and prints only the safe target", () => {
    const child = spawnSync(process.execPath, [fileURLToPath(scriptUrl), "inspect"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: validUrl },
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("Verification target: 127.0.0.1:55432/nexus_test (inspect)");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(validUrl);
  });

  it("does not print secrets when a child process rejects an explicit URL", () => {
    const invalidUrl = `https://tester:${sentinel}@127.0.0.1/nexus_test?token=${sentinel}`;
    const child = spawnSync(process.execPath, [fileURLToPath(scriptUrl), "inspect"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: invalidUrl },
    });
    expect(child.status).not.toBe(0);
    expect(`${child.stdout}${child.stderr}`).toContain("Local verification requires a loopback PostgreSQL database named nexus_test.");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(invalidUrl);
  });

  it("rejects a query host override before logging a verified target", () => {
    const invalidUrl = `postgresql://tester:${sentinel}@127.0.0.1/nexus_test?%68ost=db.example`;
    const child = spawnSync(process.execPath, [fileURLToPath(scriptUrl), "inspect"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: invalidUrl },
    });
    expect(child.status).not.toBe(0);
    expect(child.stdout).not.toContain("Verification target:");
    expect(`${child.stdout}${child.stderr}`).toContain("Local verification requires a loopback PostgreSQL database named nexus_test.");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(invalidUrl);
  });

  it("removes browser-created files and byte-restores appended, overwritten, and deleted inventory", async () => {
    const { cleanupBrowserArtifacts, snapshotBrowserArtifacts } = await helpers();
    const root = temporaryApplicationRoot();
    const capture = join(root, ".nexus-data", "email-capture", "messages.jsonl");
    const keptUpload = join(root, ".nexus-data", "uploads", "retained", "before.txt");
    const deletedUpload = join(root, ".nexus-data", "uploads", "retained", "deleted.txt");
    const newUpload = join(root, ".nexus-data", "uploads", "run", "created.txt");
    mkdirSync(join(root, ".nexus-data", "email-capture"), { recursive: true });
    mkdirSync(join(root, ".nexus-data", "uploads", "retained"), { recursive: true });
    writeFileSync(capture, "retained\n", "utf8");
    writeFileSync(keptUpload, "retained", "utf8");
    writeFileSync(deletedUpload, "restore-me", "utf8");

    const snapshot = snapshotBrowserArtifacts(root);
    mkdirSync(join(root, ".nexus-data", "uploads", "run"), { recursive: true });
    writeFileSync(newUpload, "new", "utf8");
    writeFileSync(capture, "retained\nnew-line-that-must-not-destroy-evidence\n", "utf8");
    writeFileSync(keptUpload, "overwritten", "utf8");
    rmSync(deletedUpload);
    cleanupBrowserArtifacts(snapshot);

    expect(readFileSync(capture, "utf8")).toBe("retained\n");
    expect(readFileSync(keptUpload, "utf8")).toBe("retained");
    expect(readFileSync(deletedUpload, "utf8")).toBe("restore-me");
    expect(existsSync(newUpload)).toBe(false);
  });

  it("restores a pre-existing capture file deleted during the owned browser run", async () => {
    const { cleanupBrowserArtifacts, snapshotBrowserArtifacts } = await helpers();
    const root = temporaryApplicationRoot();
    const capture = join(root, ".nexus-data", "email-capture", "messages.jsonl");
    mkdirSync(join(root, ".nexus-data", "email-capture"), { recursive: true });
    writeFileSync(capture, "retained\n", "utf8");

    const snapshot = snapshotBrowserArtifacts(root);
    rmSync(capture);
    cleanupBrowserArtifacts(snapshot);

    expect(readFileSync(capture, "utf8")).toBe("retained\n");
  });

  it("removes a capture file created by the owned browser run and refuses paths outside uploads", async () => {
    const { cleanupBrowserArtifacts, snapshotBrowserArtifacts } = await helpers();
    const root = temporaryApplicationRoot();
    const capture = join(root, ".nexus-data", "email-capture", "messages.jsonl");
    const outside = join(root, "must-not-delete.txt");
    const snapshot = snapshotBrowserArtifacts(root);
    mkdirSync(join(root, ".nexus-data", "email-capture"), { recursive: true });
    writeFileSync(capture, "new\n", "utf8");
    writeFileSync(outside, "retained", "utf8");

    cleanupBrowserArtifacts(snapshot);
    expect(existsSync(capture)).toBe(false);

    expect(() => cleanupBrowserArtifacts(snapshot, { listRegularFiles: () => [outside] })).toThrow(/outside/i);
    expect(existsSync(outside)).toBe(true);
  });

  it("runs browser artifact cleanup after both a failing child status and a spawn error", async () => {
    const { executeGuardedCommand } = await helpers();
    const snapshot = { owned: true };
    const cleanups = [];
    const dependencies = {
      action: "journeys",
      env: { TEST_ONLY: "1" },
      root: "D:/nexus",
      snapshotArtifacts: () => snapshot,
      cleanupArtifacts: (value) => cleanups.push(value),
    };

    expect(executeGuardedCommand({ file: "node", args: ["runner"] }, {
      ...dependencies,
      spawnProcess: () => ({ status: 7 }),
    })).toBe(7);
    expect(cleanups).toEqual([snapshot]);

    expect(() => executeGuardedCommand({ file: "node", args: ["runner"] }, {
      ...dependencies,
      spawnProcess: () => ({ error: new Error("spawn failed") }),
    })).toThrow("spawn failed");
    expect(cleanups).toEqual([snapshot, snapshot]);
  });

  it("anchors an injected guarded child to the resolved application root from a foreign caller directory", () => {
    const foreignDirectory = temporaryApplicationRoot();
    const program = `
      import { executeGuardedCommand } from ${JSON.stringify(scriptUrl.href)};
      let launch;
      const status = executeGuardedCommand({ file: "node", args: ["runner"] }, {
        action: "validate",
        env: { TEST_ONLY: "1" },
        root: ${JSON.stringify(repositoryRoot)},
        spawnProcess: (file, args, options) => {
          launch = { callerCwd: process.cwd(), file, args, options: { cwd: options.cwd, shell: options.shell } };
          return { status: 0 };
        },
      });
      console.log(JSON.stringify({ status, launch }));
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
      cwd: foreignDirectory,
      encoding: "utf8",
    });
    expect(child.status).toBe(0);
    const result = JSON.parse(child.stdout.trim());
    expect(result.launch.callerCwd).toBe(resolve(foreignDirectory));
    expect(result.launch.options).toEqual({ cwd: resolve(repositoryRoot), shell: false });
  });

  it("fails closed for every unsupported upload directory entry type", async () => {
    const { listRegularFiles } = await helpers();
    const unsupported = {
      name: "socket-like-entry",
      isDirectory: () => false,
      isFile: () => false,
      isSymbolicLink: () => false,
    };
    expect(() => listRegularFiles("D:/synthetic-upload-root", {
      fileExists: () => true,
      fileStatus: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
      readDirectory: () => [unsupported],
    })).toThrow(/unsupported|non-regular/i);
  });

  it("fails before reading uploads when the exact snapshot inventory exceeds its file bound", async () => {
    const { snapshotBrowserArtifacts } = await helpers();
    const root = temporaryApplicationRoot();
    const placeholder = join(root, ".nexus-data", "uploads", "placeholder");
    expect(() => snapshotBrowserArtifacts(root, {
      listRegularFiles: () => Array.from({ length: 10_001 }, () => placeholder),
    })).toThrow(/snapshot limit/i);
  });
});
