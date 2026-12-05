import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

export function usesManagedDatabase(databaseUrl) {
  if (!databaseUrl) return false;
  try {
    const url = new URL(databaseUrl);
    return ["postgres:", "postgresql:"].includes(url.protocol)
      && ["127.0.0.1", "localhost"].includes(url.hostname)
      && url.port === "55432"
      && ["/nexus", "/nexus_test"].includes(url.pathname)
      && decodeURIComponent(url.username) === "nexus";
  } catch {
    return false;
  }
}

export async function verifyManagedDatabase(root = applicationRoot) {
  let marker;
  try {
    marker = JSON.parse(await readFile(path.join(root, ".nexus-local", "postgres", "managed.json"), "utf8"));
  } catch {
    throw new Error("The repo-local database is not initialized. Run 'npm run db:local:init', or configure your own DATABASE_URL and use 'npm run dev'.");
  }
  if (marker.signature !== "nexus-local-postgres-v1" || marker.host !== "127.0.0.1" || marker.port !== 55432) {
    throw new Error("The repo-local database marker is not recognized. Inspect .nexus-local/postgres before starting it.");
  }
}

export async function startLocalDevelopment(args = process.argv.slice(2)) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Start the existing repo-local database and Next.js: npm run dev:local -- [Next.js dev options]. External DATABASE_URL values use your already-running database. This command does not initialize, migrate, or seed data.");
    return;
  }
  process.chdir(applicationRoot);
  process.env.NODE_ENV = "development";
  const { loadEnvConfig } = require("@next/env");
  loadEnvConfig(applicationRoot, true, {
    info() {},
    error() { console.error("A local environment file could not be loaded. Check its permissions and syntax."); },
  });
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing. Configure .env before starting the application.");
  }
  if (usesManagedDatabase(process.env.DATABASE_URL)) {
    if (process.platform !== "win32") {
      throw new Error("Repo-local PostgreSQL management requires Windows. Start your configured database, then run 'npm run dev'.");
    }
    await verifyManagedDatabase();
    const result = spawnSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      path.join(applicationRoot, "scripts", "postgres-local.ps1"), "start",
    ], { cwd: applicationRoot, env: process.env, stdio: "inherit", windowsHide: true });
    if (result.error || result.status !== 0) {
      throw new Error("The managed PostgreSQL server could not start. Resolve the database message above, then retry 'npm run dev:local'.");
    }
  } else {
    console.log("Using your configured database. Start that database separately if it is not running.");
  }
  // Run Next directly so signal handling does not depend on an extra npm shell.
  const nextCommand = require.resolve("next/dist/bin/next");
  process.argv = [process.execPath, nextCommand, "dev", ...args];
  require(nextCommand);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startLocalDevelopment().catch((error) => {
    console.error(error instanceof Error ? error.message : "Local development could not start.");
    process.exitCode = 1;
  });
}
