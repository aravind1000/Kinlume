import { EventEmitter } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createBrowserPlan, runBrowserHarness, stopOwnedProcess, probeBaseURL } from "../../scripts/browser-harness.mjs";
const ownerModule = await import("../../scripts/browser-runner-owner.mjs").catch(() => ({}));

class FakeChild extends EventEmitter {
  constructor(pid) { super(); this.pid = pid; this.exitCode = null; }
  finish(code) { this.exitCode = code; this.emit("exit", code, null); }
}

function plan(mode = "e2e", extraArgs = []) {
  return createBrowserPlan({ mode, extraArgs, env: { NEXUS_E2E_APP_URL: "http://127.0.0.1:3100", NEXUS_E2E_PRODUCTION: "1" }, root: "D:/nexus", nodePath: "C:/node/node.exe" });
}

function fakeProcesses(exitCode = 0) {
  const launches = [];
  const server = new FakeChild(71);
  const owner = new FakeChild(72);
  owner.send = (message, callback) => { owner.lastLaunch = message; callback?.(); queueMicrotask(() => owner.emit("message", { type: "result", code: exitCode })); };
  return { launches, server, owner, spawnProcess(file, args, options) {
    launches.push({ file, args, options });
    if (launches.length === 1) return server;
    return owner;
  } };
}

describe("browser harness", () => {
  it("builds exact shell-free production and development commands", () => {
    const production = plan("journeys");
    expect(production.server.file).toBe("C:/node/node.exe");
    expect(production.server.args).toEqual(["D:/nexus/scripts/start-production.mjs"]);
    expect(production.runner.file).toBe("C:/node/node.exe");
    expect(production.runner.args).toEqual([
      "D:/nexus/node_modules/@playwright/test/cli.js", "test",
      "tests/e2e/onboarding.spec.ts", "tests/e2e/launch-legal-access.spec.ts", "tests/e2e/privacy-authorization.spec.ts",
      "tests/e2e/blocked-accounts.spec.ts",
      "tests/e2e/production-workflows.spec.ts", "tests/e2e/resource-workflows.spec.ts",
      "tests/e2e/stateful-core-journey.spec.ts", "tests/e2e/matching-v2.spec.ts",
      "tests/e2e/product-upgrade.spec.ts", "--project=chromium", "--workers=1",
      "--retries=0", "--reporter=line",
    ]);
    expect(production.runner.env.NEXUS_E2E_EXTERNAL_SERVER).toBe("1");
    expect(production.server.options.shell).toBe(false);
    expect(production.runner.options.shell).toBe(false);
    expect(production.owner.args).toEqual(["D:/nexus/scripts/browser-runner-owner.mjs"]);
    expect(production.owner.options.shell).toBe(false);
    expect(production.runnerTimeoutMs).toBeGreaterThan(0);
    expect(production.runnerTimeoutMs).toBeLessThanOrEqual(30 * 60_000);
    expect(() => plan("journeys", ["--grep", "skip-me"])).toThrow(/fixed/);

    const development = createBrowserPlan({ mode: "e2e", extraArgs: ["--project=chromium"], env: { NEXUS_E2E_APP_URL: "http://localhost:3000" }, root: "D:/nexus", nodePath: "C:/node/node.exe" });
    expect(development.server.args).toEqual(["D:/nexus/node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", "3000"]);
    expect(development.server.options.env.HOSTNAME).toBe("localhost");
    expect(development.runner.args).toEqual(["D:/nexus/node_modules/@playwright/test/cli.js", "test", "--project=chromium"]);
    expect(() => createBrowserPlan({ mode: "e2e", env: { NEXUS_E2E_APP_URL: "https://example.com" }, root: "D:/nexus", nodePath: "C:/node/node.exe" })).toThrow(/loopback/);
  });

  it.each([0, 7])("propagates Playwright exit %i and cleans the live owned wrapper tree", async (code) => {
    const fake = fakeProcesses(code);
    const cleaned = [];
    let probes = 0;
    const status = await runBrowserHarness(plan(), {
      spawnProcess: fake.spawnProcess,
      probe: async () => ++probes > 1,
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); child.finish(0); },
    });
    expect(status).toBe(code);
    expect(fake.launches).toHaveLength(2);
    expect(fake.launches.every(({ options }) => options.shell === false)).toBe(true);
    expect(fake.owner.lastLaunch).toMatchObject({ type: "launch", file: "C:/node/node.exe", args: ["D:/nexus/node_modules/@playwright/test/cli.js", "test"] });
    expect(cleaned).toEqual([72, 71]);
  });

  it("bounds a hung Playwright runner and cleans both owned roots", async () => {
    const fake = fakeProcesses();
    fake.owner.send = (_message, callback) => callback?.();
    const cleaned = [];
    let probes = 0;
    await expect(runBrowserHarness({ ...plan(), runnerTimeoutMs: 10 }, {
      spawnProcess: fake.spawnProcess, probe: async () => ++probes > 1,
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); child.finish(1); },
    })).rejects.toThrow(/Playwright.*timed out/i);
    expect(cleaned).toEqual([72, 71]);
  });

  it("bounds a stuck IPC launch acknowledgement before Playwright reports", async () => {
    const fake = fakeProcesses();
    fake.owner.send = () => { /* Simulate a lost IPC acknowledgement. */ };
    const cleaned = [];
    let probes = 0;
    await expect(runBrowserHarness({ ...plan(), runnerTimeoutMs: 10 }, {
      spawnProcess: fake.spawnProcess, probe: async () => ++probes > 1,
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); child.finish(1); },
    })).rejects.toThrow(/Playwright.*timed out/i);
    expect(cleaned).toEqual([72, 71]);
  });

  it("fails if the ownership wrapper exits before reporting the child", async () => {
    const fake = fakeProcesses();
    fake.owner.send = (_message, callback) => { callback?.(); queueMicrotask(() => fake.owner.finish(3)); };
    const cleaned = [];
    let probes = 0;
    await expect(runBrowserHarness(plan(), {
      spawnProcess: fake.spawnProcess, probe: async () => ++probes > 1,
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); child.finish(1); },
    })).rejects.toThrow(/wrapper.*exited/i);
    expect(cleaned).toEqual([71]);
  });

  it("times out readiness without launching Playwright and cleans the server", async () => {
    const fake = fakeProcesses();
    const cleaned = [];
    let clock = 0;
    await expect(runBrowserHarness({ ...plan(), readinessTimeoutMs: 20 }, {
      spawnProcess: fake.spawnProcess, probe: async () => false,
      now: () => clock, pause: async () => { clock += 10; },
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); child.finish(0); },
    })).rejects.toThrow(/ready|timed out/i);
    expect(fake.launches).toHaveLength(1);
    expect(cleaned).toEqual([71]);
  });

  it("refuses to adopt an existing listener before spawning its server", async () => {
    const fake = fakeProcesses();
    await expect(runBrowserHarness(plan(), { spawnProcess: fake.spawnProcess, probe: async () => true })).rejects.toThrow(/already|occupied/i);
    expect(fake.launches).toHaveLength(0);
  });

  it("treats every HTTP response as a live listener and network failure as unavailable", async () => {
    expect(await probeBaseURL("http://127.0.0.1:3100", { request: async () => ({ status: 404, ok: false }) })).toBe(true);
    expect(await probeBaseURL("http://127.0.0.1:3100", { request: async () => ({ status: 302, ok: false }) })).toBe(true);
    expect(await probeBaseURL("http://127.0.0.1:3100", { request: async () => { throw new Error("connection refused"); } })).toBe(false);
  });

  it("cleans the server even when runner cleanup fails", async () => {
    const controller = new AbortController();
    const server = new FakeChild(71);
    const runner = new FakeChild(72);
    runner.send = (_message, callback) => { callback?.(); queueMicrotask(() => controller.abort()); };
    const cleaned = [];
    let launches = 0;
    let probes = 0;
    await expect(runBrowserHarness(plan(), {
      signal: controller.signal, probe: async () => ++probes > 1,
      spawnProcess: () => { launches++; if (launches === 1) return server; return runner; },
      stopOwnedProcess: async (child) => { cleaned.push(child.pid); if (child === runner) throw new Error("runner cleanup failed"); child.finish(0); },
    })).rejects.toThrow("runner cleanup failed");
    expect(cleaned).toEqual([72, 71]);
  });

  it("fails immediately when the server exits before readiness", async () => {
    const fake = fakeProcesses();
    let probes = 0;
    await expect(runBrowserHarness(plan(), {
      spawnProcess: (...args) => { const child = fake.spawnProcess(...args); queueMicrotask(() => child.finish(3)); return child; },
      probe: async () => { probes++; return false; }, pause: async () => new Promise(() => {}),
      stopOwnedProcess: async () => { throw new Error("Exited process must not be killed"); },
    })).rejects.toThrow(/exited/);
    expect(fake.launches).toHaveLength(1);
    expect(probes).toBeLessThanOrEqual(2);
  });

  it("uses taskkill with a fixed owned PID and bounded execution on Windows", async () => {
    const child = new FakeChild(73);
    const commands = [];
    await stopOwnedProcess(child, { platform: "win32", runCommand: (file, args, options) => {
      commands.push({ file, args, options }); queueMicrotask(() => child.finish(1)); return { status: 0 };
    } });
    expect(commands).toHaveLength(1);
    expect(commands[0].file).toBe("taskkill.exe");
    expect(commands[0].args).toEqual(["/PID", "73", "/T", "/F"]);
    expect(commands[0].options.shell).toBe(false);
    expect(commands[0].options.timeout).toBeGreaterThan(0);
  });

  it("relays child success and failure without releasing the ownership wrapper", () => {
    expect(typeof ownerModule.attachOwnedRunner).toBe("function");
    for (const code of [0, 7]) {
      const port = new EventEmitter();
      const messages = [];
      port.send = (message) => messages.push(message);
      const child = new FakeChild(91);
      const launches = [];
      ownerModule.attachOwnedRunner(port, (file, args, options) => { launches.push({ file, args, options }); return child; });
      port.emit("message", { type: "launch", file: "C:/node/node.exe", args: ["D:/nexus/node_modules/@playwright/test/cli.js", "test"], cwd: "D:/nexus" });
      expect(launches).toHaveLength(1);
      expect(launches[0].options.shell).toBe(false);
      expect(launches[0].options.env).toBe(process.env);
      child.finish(code);
      expect(messages).toEqual([{ type: "result", code }]);
      expect(port.listenerCount("message")).toBe(1);
    }
  });

  it("relays child spawn errors as failure while keeping ownership alive", () => {
    expect(typeof ownerModule.attachOwnedRunner).toBe("function");
    const port = new EventEmitter();
    const messages = [];
    port.send = (message) => messages.push(message);
    const child = new FakeChild(91);
    ownerModule.attachOwnedRunner(port, () => child);
    port.emit("message", { type: "launch", file: "C:/node/node.exe", args: ["cli.js"], cwd: "D:/nexus" });
    child.emit("error", new Error("spawn failed"));
    expect(messages).toEqual([{ type: "result", code: 1 }]);
    expect(port.listenerCount("message")).toBe(1);
  });

  it.skipIf(process.env.NEXUS_TEST_PROCESS_TREE !== "1")("keeps a real ownership root alive after a disposable Node child exits, then reaps that exact root", async () => {
    const owner = spawn(process.execPath, [fileURLToPath(new URL("../../scripts/browser-runner-owner.mjs", import.meta.url))], {
      cwd: process.cwd(), env: process.env, stdio: ["ignore", "ignore", "ignore", "ipc"],
      shell: false, windowsHide: true, detached: process.platform !== "win32",
    });
    try {
      const result = new Promise((resolveResult, rejectResult) => {
        owner.once("message", resolveResult);
        owner.once("error", rejectResult);
      });
      owner.send({ type: "launch", file: process.execPath, args: ["-e", "process.exit(0)"], cwd: process.cwd() });
      expect(await Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(new Error("Owner did not report child exit")), 3_000))])).toEqual({ type: "result", code: 0 });
      expect(owner.exitCode).toBeNull();
      await stopOwnedProcess(owner, { runCommand: (file, args, options) => {
        const result = spawnSync(file, args, { ...options, stdio: "pipe", encoding: "utf8" });
        if (result.status !== 0) throw new Error(`Owned taskkill failed: ${result.error?.code ?? result.status}: ${result.stderr ?? ""}`);
        return result;
      } });
      expect(owner.exitCode).not.toBeNull();
    } finally {
      if (owner.exitCode === null) owner.kill();
    }
  }, 10_000);

});
