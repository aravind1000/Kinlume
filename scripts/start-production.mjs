import { access, cp, lstat, readFile, readdir, realpath, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));

async function validateDirectoryChain(directory) {
  const absoluteDirectory = path.resolve(directory);
  const volume = path.parse(absoluteDirectory).root;
  const segments = path.relative(volume, absoluteDirectory).split(path.sep).filter(Boolean);
  let current = volume;
  for (const segment of ["", ...segments]) {
    current = path.join(current, segment);
    const metadata = await lstat(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new Error("Standalone preparation refuses symbolic links or redirected directories.");
    }
    const resolved = await realpath(current);
    const samePath = process.platform === "win32"
      ? resolved.toLowerCase() === current.toLowerCase()
      : resolved === current;
    if (!samePath) {
      throw new Error("Standalone preparation refuses symbolic links or redirected directories.");
    }
  }
}

export async function removeStandaloneEnvironmentFiles(root = applicationRoot) {
  const standaloneDirectory = path.resolve(root, ".next", "standalone");
  await validateDirectoryChain(standaloneDirectory);
  const files = (await readdir(standaloneDirectory)).filter((name) => name === ".env" || name.startsWith(".env."));
  // Validate the complete set before deleting anything. Never follow a link to
  // the application's root environment, and never recursively remove folders.
  for (const name of files) {
    const metadata = await lstat(path.join(standaloneDirectory, name));
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error("Standalone environment cleanup refuses non-regular files or symbolic links.");
    }
  }
  for (const name of files) {
    await validateDirectoryChain(standaloneDirectory);
    const target = path.join(standaloneDirectory, name);
    const metadata = await lstat(target);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error("Standalone environment cleanup refuses non-regular files or symbolic links.");
    }
    await unlink(target);
  }
  return files.length;
}

export function serverOptions(environment, args = []) {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: "string", short: "p" },
      hostname: { type: "string", short: "H" },
      keepAliveTimeout: { type: "string" },
    },
  });
  const portValue = values.port ?? environment.PORT ?? "3000";
  if (!/^\d+$/.test(portValue) || Number(portValue) < 1 || Number(portValue) > 65535) {
    throw new Error("PORT must be a whole number from 1 to 65535.");
  }
  const keepAliveValue = values.keepAliveTimeout ?? environment.KEEP_ALIVE_TIMEOUT;
  if (keepAliveValue !== undefined && (!/^\d+$/.test(keepAliveValue) || !Number.isSafeInteger(Number(keepAliveValue)))) {
    throw new Error("KEEP_ALIVE_TIMEOUT must be a non-negative whole number of milliseconds.");
  }
  return {
    port: Number(portValue),
    hostname: (values.hostname ?? environment.HOSTNAME)?.trim() || "0.0.0.0",
    ...(keepAliveValue === undefined ? {} : { keepAliveTimeout: Number(keepAliveValue) }),
  };
}

export async function prepareStandalone(root = applicationRoot) {
  const standaloneDirectory = path.join(root, ".next", "standalone");
  const entry = path.join(standaloneDirectory, "server.js");
  let manifest;
  let buildId;
  let standaloneBuildId;
  try {
    await access(entry);
    buildId = (await readFile(path.join(root, ".next", "BUILD_ID"), "utf8")).trim();
    standaloneBuildId = (await readFile(path.join(standaloneDirectory, ".next", "BUILD_ID"), "utf8")).trim();
    manifest = JSON.parse(await readFile(path.join(standaloneDirectory, ".next", "required-server-files.json"), "utf8"));
  } catch {
    throw new Error("The standalone production build is missing or incomplete. Run 'npm run build' first.");
  }
  if (!buildId || buildId !== standaloneBuildId) {
    throw new Error("The standalone artifact does not match the latest build. Run 'npm run build' again before starting production.");
  }
  if (manifest.config?.output !== "standalone") {
    throw new Error("The build does not use standalone output. Rebuild with this repository's Next.js configuration.");
  }
  // Next copies loaded .env files into standalone output. Deployment artifacts
  // must not contain those credentials; runtime configuration stays external.
  await removeStandaloneEnvironmentFiles(root);
  try {
    await cp(path.join(root, ".next", "static"), path.join(standaloneDirectory, ".next", "static"), { recursive: true });
    await cp(path.join(root, "public"), path.join(standaloneDirectory, "public"), { recursive: true });
  } catch {
    throw new Error("Could not prepare production static assets. Check that public and .next/static exist and the build directory is writable.");
  }
  return { standaloneDirectory, entry, config: manifest.config };
}

export async function startProduction(args = process.argv.slice(2), root = applicationRoot) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Start the Kinlume production build: npm start -- [--port 3000] [--hostname 0.0.0.0] [--keepAliveTimeout 5000]\nPrepare assets and remove bundled environment files without starting a server: node scripts/start-production.mjs --prepare-only");
    return;
  }
  const prepareOnly = args.includes("--prepare-only");
  if (prepareOnly && args.length !== 1) throw new Error("--prepare-only cannot be combined with server options.");
  const { standaloneDirectory, entry, config } = await prepareStandalone(root);
  if (prepareOnly) return;
  const requireStandalone = createRequire(entry);
  process.env.NODE_ENV = "production";
  // Keep uploads and captured email in the same .nexus-data directory as dev.
  // The generated server.js changes cwd to standalone, so use its bootstrap
  // with an explicit server directory instead of importing that entry point.
  process.chdir(root);
  const { loadEnvConfig } = requireStandalone("@next/env");
  loadEnvConfig(root, false, {
    info() {},
    error() { console.error("A local environment file could not be loaded. Check its permissions and syntax."); },
  });
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
  const options = serverOptions(process.env, args);
  requireStandalone("next");
  const { startServer } = requireStandalone("next/dist/server/lib/start-server");
  await startServer({ dir: standaloneDirectory, isDev: false, allowRetry: false, ...options });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startProduction().catch((error) => {
    console.error(error instanceof Error ? error.message : "The production server could not start.");
    process.exitCode = 1;
  });
}
