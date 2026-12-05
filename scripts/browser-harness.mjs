// Owns the browser test server so Playwright never has to tear down a Windows
// command-shell process tree. No server or browser is started when imported.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));
const journeyFiles = [
  "tests/e2e/onboarding.spec.ts",
  "tests/e2e/launch-legal-access.spec.ts",
  "tests/e2e/privacy-authorization.spec.ts",
  "tests/e2e/blocked-accounts.spec.ts",
  "tests/e2e/production-workflows.spec.ts",
  "tests/e2e/resource-workflows.spec.ts",
  "tests/e2e/stateful-core-journey.spec.ts",
  "tests/e2e/matching-v2.spec.ts",
  "tests/e2e/product-upgrade.spec.ts",
];
const pauseFor = (ms) => new Promise((resolvePause) => setTimeout(resolvePause, ms));

function loopbackBaseURL(env) {
  let url;
  try {
    url = new URL(env.NEXUS_E2E_APP_URL ?? env.NEXTAUTH_URL ?? "http://localhost:3000");
  } catch {
    throw new Error("Browser tests require an HTTP loopback base URL.");
  }
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("Browser tests require an HTTP loopback base URL without a path, credentials, query, or fragment.");
  }
  return url;
}

export function createBrowserPlan({ mode, extraArgs = [], env = process.env, root = applicationRoot, nodePath = process.execPath, platform = process.platform }) {
  if (!["e2e", "journeys"].includes(mode)) throw new Error("Choose the e2e or journeys action.");
  if (mode === "journeys" && extraArgs.length) throw new Error("The journeys action has a fixed Playwright command.");
  const baseURL = loopbackBaseURL(env);
  const directory = root.replaceAll("\\", "/").replace(/\/$/, "");
  const port = baseURL.port || "80";
  const hostname = baseURL.hostname === "[::1]" ? "::1" : baseURL.hostname;
  const serverEnv = { ...env, HOSTNAME: hostname, PORT: port };
  const runnerEnv = { ...env, NEXUS_E2E_APP_URL: baseURL.origin, NEXUS_E2E_EXTERNAL_SERVER: "1" };
  const commonOptions = { cwd: root, stdio: "inherit", shell: false, windowsHide: true, detached: platform !== "win32" };
  const production = env.NEXUS_E2E_PRODUCTION === "1";
  return {
    baseURL: baseURL.origin,
    readinessTimeoutMs: 120_000,
    runnerTimeoutMs: 30 * 60_000,
    server: {
      file: nodePath,
      args: production
        ? [`${directory}/scripts/start-production.mjs`]
        : [`${directory}/node_modules/next/dist/bin/next`, "dev", "--hostname", hostname, "--port", port],
      options: { ...commonOptions, env: serverEnv },
    },
    runner: {
      file: nodePath,
      args: [`${directory}/node_modules/@playwright/test/cli.js`, "test", ...(mode === "journeys"
        ? [...journeyFiles, "--project=chromium", "--workers=1", "--retries=0", "--reporter=line"]
        : extraArgs)],
      env: runnerEnv,
      options: { ...commonOptions, env: runnerEnv },
    },
    owner: {
      file: nodePath,
      args: [`${directory}/scripts/browser-runner-owner.mjs`],
      options: { ...commonOptions, env: runnerEnv, stdio: ["inherit", "inherit", "inherit", "ipc"] },
    },
  };
}

function observeExit(child) {
  let ended = child.exitCode !== null;
  const promise = ended
    ? Promise.resolve({ code: child.exitCode, signal: child.signalCode })
    : new Promise((resolveExit) => {
      child.once("exit", (code, signal) => { ended = true; resolveExit({ code, signal }); });
      child.once("error", (error) => { ended = true; resolveExit({ error }); });
    });
  return { promise, get ended() { return ended; } };
}

export async function probeBaseURL(baseURL, { request = fetch } = {}) {
  try {
    await request(baseURL, { redirect: "manual", signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
}

export async function stopOwnedProcess(child, { platform = process.platform, runCommand = spawnSync, signalProcess = process.kill, pause = pauseFor } = {}) {
  if (!Number.isSafeInteger(child.pid) || child.pid < 1 || child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  if (platform === "win32") {
    // Fixed executable and argv; the PID comes only from our own spawned child.
    runCommand("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      shell: false, windowsHide: true, timeout: 5_000, stdio: "ignore",
    });
    if (await Promise.race([exited.then(() => true), pause(2_000).then(() => false)])) return;
    throw new Error("The owned browser test process tree did not exit after taskkill.");
  }
  try { signalProcess(-child.pid, "SIGTERM"); } catch { /* Already exited. */ }
  if (await Promise.race([exited.then(() => true), pause(5_000).then(() => false)])) return;
  try { signalProcess(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
  if (await Promise.race([exited.then(() => true), pause(2_000).then(() => false)])) return;
  throw new Error("The owned browser test process group did not exit.");
}

export async function runBrowserHarness(plan, {
  spawnProcess = spawn,
  probe = probeBaseURL,
  now = Date.now,
  pause = pauseFor,
  stopOwnedProcess: stop = stopOwnedProcess,
  signal,
} = {}) {
  if (await probe(plan.baseURL)) throw new Error("The browser test base URL is already occupied.");
  const server = spawnProcess(plan.server.file, plan.server.args, plan.server.options);
  const serverExit = observeExit(server);
  let owner;
  let ownerExit;
  let runnerTimer;
  const abort = signal && new Promise((resolveAbort) => {
    if (signal.aborted) resolveAbort({ kind: "abort" });
    else signal.addEventListener("abort", () => resolveAbort({ kind: "abort" }), { once: true });
  });
  const race = (items) => Promise.race(abort ? [...items, abort] : items);
  try {
    const deadline = now() + plan.readinessTimeoutMs;
    while (now() < deadline) {
      const result = await race([
        Promise.resolve().then(() => probe(plan.baseURL)).then((ready) => ({ kind: "probe", ready })),
        serverExit.promise.then((exit) => ({ kind: "server-exit", exit })),
      ]);
      if (result.kind === "abort") throw new Error("Browser test run was interrupted.");
      if (result.kind === "server-exit") throw new Error("Browser test server exited before readiness.");
      if (result.ready) {
        if (serverExit.ended) throw new Error("Browser test server exited before readiness.");
        break;
      }
      const waiting = await race([
        pause(250).then(() => ({ kind: "pause" })),
        serverExit.promise.then((exit) => ({ kind: "server-exit", exit })),
      ]);
      if (waiting.kind === "abort") throw new Error("Browser test run was interrupted.");
      if (waiting.kind === "server-exit") throw new Error("Browser test server exited before readiness.");
    }
    if (now() >= deadline) throw new Error("Browser test server readiness timed out.");
    owner = spawnProcess(plan.owner.file, plan.owner.args, plan.owner.options);
    ownerExit = observeExit(owner);
    // One deadline covers IPC launch acknowledgement and the entire test run.
    const runnerDeadline = new Promise((resolveDeadline) => {
      runnerTimer = setTimeout(() => resolveDeadline({ kind: "timeout" }), plan.runnerTimeoutMs);
    });
    const childResult = new Promise((resolveResult) => owner.on("message", (message) => {
      if (message?.type === "result" && Number.isInteger(message.code)) resolveResult(message.code);
    }));
    const launch = new Promise((resolveLaunch, rejectLaunch) => {
      owner.send({ type: "launch", file: plan.runner.file, args: plan.runner.args, cwd: plan.runner.options.cwd },
        (error) => error ? rejectLaunch(error) : resolveLaunch());
    });
    const launchOutcome = await race([
      launch.then(() => ({ kind: "launched" })),
      ownerExit.promise.then(() => ({ kind: "owner-exit" })),
      serverExit.promise.then(() => ({ kind: "server-exit" })),
      runnerDeadline,
    ]);
    if (launchOutcome.kind === "timeout") throw new Error("Playwright runner timed out.");
    if (launchOutcome.kind === "abort") throw new Error("Browser test run was interrupted.");
    if (launchOutcome.kind === "server-exit") throw new Error("Browser test server exited during Playwright launch.");
    if (launchOutcome.kind === "owner-exit") throw new Error("Browser runner ownership wrapper exited before launch.");
    const outcome = await race([
      childResult.then((code) => ({ kind: "runner-result", code })),
      ownerExit.promise.then((exit) => ({ kind: "owner-exit", exit })),
      serverExit.promise.then((exit) => ({ kind: "server-exit", exit })),
      runnerDeadline,
    ]);
    if (outcome.kind === "abort") throw new Error("Browser test run was interrupted.");
    if (outcome.kind === "server-exit") throw new Error("Browser test server exited during Playwright.");
    if (outcome.kind === "owner-exit") throw new Error("Browser runner ownership wrapper exited before reporting Playwright.");
    if (outcome.kind === "timeout") throw new Error("Playwright runner timed out.");
    if (ownerExit.ended) throw new Error("Browser runner ownership wrapper exited before cleanup.");
    return outcome.code;
  } finally {
    if (runnerTimer) clearTimeout(runnerTimer);
    try {
      // The wrapper stays live after reporting its child's exit, so taskkill
      // always has a stable owned PID from which to remove any descendants.
      if (owner && !ownerExit.ended) await stop(owner);
    } finally {
      if (!serverExit.ended) await stop(server);
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const plan = createBrowserPlan({ mode: process.argv[2], extraArgs: process.argv.slice(3) });
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  runBrowserHarness(plan, { signal: controller.signal }).then(
    (status) => { process.exitCode = status; },
    (error) => { console.error(error instanceof Error ? error.message : "Browser test harness failed."); process.exitCode = 1; },
  ).finally(() => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  });
}
