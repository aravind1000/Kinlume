// Runs checks only against the explicitly named disposable local database.
// Credentials are inherited by child processes and never printed.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "dotenv";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));
const actions = new Set(["inspect", "validate", "reset", "migrations", "deploy", "seed", "test", "build", "e2e", "journeys"]);
const actionHelp = "inspect, validate, reset, migrations, deploy, seed, test, build, e2e, or journeys";
const maximumArtifactFiles = 10_000;
const maximumArtifactBytes = 256 * 1024 * 1024;

function resolveNpmCli() {
  const executableDirectory = dirname(process.execPath);
  const candidates = [
    process.env.npm_execpath,
    join(executableDirectory, "node_modules", "npm", "bin", "npm-cli.js"),
    resolve(executableDirectory, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  const found = candidates.find((candidate) => candidate && candidate.endsWith("npm-cli.js") && existsSync(candidate));
  if (!found) throw new Error("The npm CLI was not found next to Node.js. Install npm before guarded verification.");
  return found;
}

export function guardedCommandPlan(action, { nodePath = process.execPath, npmCli, root = applicationRoot } = {}) {
  if (!actions.has(action)) throw new Error(`Choose ${actionHelp} action.`);
  if (action === "inspect") return null;
  const normalizedRoot = root.replaceAll("\\", "/").replace(/\/$/, "");
  if (action === "reset") {
    return {
      file: nodePath,
      args: [`${normalizedRoot}/node_modules/prisma/build/index.js`, "migrate", "reset", "--force", "--skip-seed"],
    };
  }
  if (action === "migrations") {
    return { file: nodePath, args: [`${normalizedRoot}/scripts/migration-rehearsal.mjs`] };
  }
  if (action === "e2e" || action === "journeys") {
    return { file: nodePath, args: [`${normalizedRoot}/scripts/browser-harness.mjs`, action, ...(action === "e2e" ? ["--workers=1", "--retries=0", "--reporter=line"] : [])] };
  }
  const cli = npmCli ?? resolveNpmCli();
  const script = { validate: "db:validate", deploy: "db:deploy", seed: "db:seed", test: "test:full", build: "build" }[action];
  return { file: nodePath, args: [cli, "run", script, ...(action === "seed" ? ["--", "--confirm-demo-data"] : [])] };
}

export function listRegularFiles(root, {
  fileExists = existsSync,
  fileStatus = lstatSync,
  readDirectory = readdirSync,
} = {}) {
  if (!fileExists(root)) return [];
  const rootEntry = fileStatus(root);
  if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
    throw new Error("The browser artifact upload root must be a real directory.");
  }
  const files = [];
  const visit = (directory) => {
    for (const entry of readDirectory(directory, { withFileTypes: true })) {
      const candidate = join(directory, entry.name);
      if (entry.isDirectory()) visit(candidate);
      else if (entry.isFile()) files.push(resolve(candidate));
      else if (entry.isSymbolicLink()) throw new Error("Browser artifact cleanup refuses symbolic links under uploads.");
      else throw new Error("Browser artifact cleanup refuses unsupported non-regular entries under uploads.");
    }
  };
  visit(root);
  return files;
}

function relativeFileWithin(root, candidate) {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  if (!resolvedCandidate.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error("Browser artifact cleanup refused a file outside its owned root.");
  }
  const name = relative(resolvedRoot, resolvedCandidate);
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(`..${sep}`)) {
    throw new Error("Browser artifact cleanup refused a file outside its owned root.");
  }
  return name;
}

function pathExists(candidate) {
  try {
    lstatSync(candidate);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function assertDirectoryChain(root, target, { create = false } = {}) {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error("Browser artifact cleanup refused a directory outside its owned root.");
  }
  const rootEntry = lstatSync(resolvedRoot);
  if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
    throw new Error("Browser artifact cleanup requires a real application root directory.");
  }
  const relativeTarget = relative(resolvedRoot, resolvedTarget);
  if (!relativeTarget) return;
  let current = resolvedRoot;
  let missing = false;
  for (const segment of relativeTarget.split(sep)) {
    current = join(current, segment);
    if (!missing && pathExists(current)) {
      const entry = lstatSync(current);
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        throw new Error("Browser artifact cleanup refuses non-directory or linked parent paths.");
      }
      continue;
    }
    missing = true;
    if (create) mkdirSync(current);
  }
}

function assertSnapshotBounds(fileCount, totalBytes) {
  if (fileCount > maximumArtifactFiles || totalBytes > maximumArtifactBytes) {
    throw new Error("Browser artifact inventory exceeds the guarded snapshot limit.");
  }
}

export function snapshotBrowserArtifacts(root = applicationRoot, { listRegularFiles: listFiles = listRegularFiles } = {}) {
  const resolvedRoot = resolve(root);
  const capturePath = join(resolvedRoot, ".nexus-data", "email-capture", "messages.jsonl");
  const uploadRoot = join(resolvedRoot, ".nexus-data", "uploads");
  assertDirectoryChain(resolvedRoot, dirname(capturePath));
  assertDirectoryChain(resolvedRoot, uploadRoot);
  let totalBytes = 0;
  let fileCount = 0;
  let captureBytes = null;
  if (pathExists(capturePath)) {
    const entry = lstatSync(capturePath);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error("Browser artifact snapshot requires a regular capture file.");
    }
    assertSnapshotBounds(fileCount + 1, totalBytes + entry.size);
    captureBytes = readFileSync(capturePath);
    totalBytes += captureBytes.length;
    fileCount += 1;
    assertSnapshotBounds(fileCount, totalBytes);
  }
  const listedUploadFiles = listFiles(uploadRoot);
  assertSnapshotBounds(fileCount + listedUploadFiles.length, totalBytes);
  const uploadFiles = listedUploadFiles.map((file) => {
    const relativeName = relativeFileWithin(uploadRoot, file);
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error("Browser artifact snapshot requires regular upload files.");
    }
    assertSnapshotBounds(fileCount + 1, totalBytes + entry.size);
    const bytes = readFileSync(file);
    totalBytes += bytes.length;
    fileCount += 1;
    assertSnapshotBounds(fileCount, totalBytes);
    return Object.freeze({ relativeName, bytes });
  }).sort((left, right) => left.relativeName.localeCompare(right.relativeName));
  return Object.freeze({
    root: resolvedRoot,
    capturePath,
    captureBytes,
    uploadRoot,
    uploadFiles: Object.freeze(uploadFiles),
  });
}

export function cleanupBrowserArtifacts(snapshot, {
  listRegularFiles: listFiles = listRegularFiles,
  removeFile = unlinkSync,
} = {}) {
  const resolvedRoot = resolve(snapshot.root);
  const expectedCapture = join(resolvedRoot, ".nexus-data", "email-capture", "messages.jsonl");
  const expectedUploadRoot = join(resolvedRoot, ".nexus-data", "uploads");
  if (resolve(snapshot.capturePath) !== expectedCapture || resolve(snapshot.uploadRoot) !== expectedUploadRoot) {
    throw new Error("Browser artifact cleanup received an invalid snapshot root.");
  }

  assertDirectoryChain(resolvedRoot, dirname(expectedCapture));
  assertDirectoryChain(resolvedRoot, expectedUploadRoot);

  if (snapshot.captureBytes === null && pathExists(expectedCapture)) {
    const captureEntry = lstatSync(expectedCapture);
    if (!captureEntry.isFile() || captureEntry.isSymbolicLink()) {
      throw new Error("Browser artifact cleanup refused a non-regular capture path.");
    }
    removeFile(expectedCapture);
  }

  const retainedUploads = new Set(snapshot.uploadFiles.map(({ relativeName }) => relativeName));
  for (const file of listFiles(expectedUploadRoot)) {
    const relativeName = relativeFileWithin(expectedUploadRoot, file);
    if (retainedUploads.has(relativeName)) continue;
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error("Browser artifact cleanup refused a non-regular upload path.");
    }
    removeFile(file);
  }

  if (snapshot.captureBytes !== null) {
    assertDirectoryChain(resolvedRoot, dirname(expectedCapture), { create: true });
    if (pathExists(expectedCapture)) {
      const entry = lstatSync(expectedCapture);
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error("Browser artifact cleanup refused a non-regular capture path.");
      }
    }
    writeFileSync(expectedCapture, snapshot.captureBytes);
  }

  for (const { relativeName, bytes } of snapshot.uploadFiles) {
    const file = join(expectedUploadRoot, relativeName);
    relativeFileWithin(expectedUploadRoot, file);
    assertDirectoryChain(resolvedRoot, dirname(file), { create: true });
    if (pathExists(file)) {
      const entry = lstatSync(file);
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error("Browser artifact cleanup refused a non-regular upload path.");
      }
    }
    writeFileSync(file, bytes);
  }
}

export function executeGuardedCommand(command, {
  action,
  env,
  root = applicationRoot,
  spawnProcess = spawnSync,
  snapshotArtifacts = snapshotBrowserArtifacts,
  cleanupArtifacts = cleanupBrowserArtifacts,
} = {}) {
  const resolvedRoot = resolve(root);
  const artifactSnapshot = ["e2e", "journeys"].includes(action) ? snapshotArtifacts(resolvedRoot) : null;
  try {
    const child = spawnProcess(command.file, command.args, {
      cwd: resolvedRoot,
      shell: false,
      stdio: "inherit",
      env,
    });
    if (child.error) throw child.error;
    return child.status ?? 1;
  } finally {
    if (artifactSnapshot) cleanupArtifacts(artifactSnapshot);
  }
}

export function resolveTestDatabase(env, readLocal) {
  const local = Object.hasOwn(env, "NEXUS_TEST_DATABASE_URL") ? {} : readLocal();
  const testUrl = Object.hasOwn(env, "NEXUS_TEST_DATABASE_URL")
    ? env.NEXUS_TEST_DATABASE_URL
    : local.NEXUS_TEST_DATABASE_URL;
  if (!testUrl) throw new Error("NEXUS_TEST_DATABASE_URL must name the disposable nexus_test database.");
  return { testUrl, local };
}

export function validateTestDatabaseUrl(testUrl) {
  let url;
  try {
    url = new URL(testUrl);
  } catch {
    throw new Error("Local verification requires a loopback PostgreSQL database named nexus_test.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== "/nexus_test" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Local verification requires a loopback PostgreSQL database named nexus_test.");
  }
  const query = [...url.searchParams];
  if (query.length > 1 || (query.length === 1 && (query[0][0] !== "schema" || query[0][1] !== "public"))) {
    throw new Error("Local verification requires a loopback PostgreSQL database named nexus_test.");
  }
  return url;
}

export function createGuardedEnvironment({ processEnvironment, local, testUrl, action }) {
  return {
    ...processEnvironment,
    ...local,
    DATABASE_URL: testUrl,
    NEXUS_TEST_DATABASE_URL: testUrl,
    AUTH_SECRET: "nexus-isolated-test-only-48e2cb937af01765a69c",
    REGISTRATION_MODE: "invitation-only",
    LAUNCH_INVITATION_HMAC_SECRET: "nexus-test-launch-invitation-hmac-819f30663800",
    LEGAL_EVIDENCE_HMAC_SECRET: "nexus-test-legal-evidence-hmac-80cab39d38f3",
    NEXTAUTH_URL: "http://localhost:3100",
    NEXT_PUBLIC_APP_URL: "http://localhost:3100",
    NEXUS_E2E_APP_URL: "http://localhost:3100",
    PORT: "3100",
    ...(["e2e", "journeys"].includes(action) ? { TRUST_PROXY_MODE: "single" } : {}),
    AI_PROVIDER: "mock",
    PAYMENT_PROVIDER: "mock",
    STORAGE_PROVIDER: "local",
    RATE_LIMIT_PROVIDER: "database",
    EMAIL_PROVIDER: "capture",
    EMAIL_QUEUE_KEY_ID: "nexus-test-email-key",
    EMAIL_QUEUE_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
    EMAIL_QUEUE_DECRYPTION_KEYS: "{}",
    ALLOW_INSECURE_PRODUCTION_PROVIDERS: "true",
    NEXUS_E2E_PRODUCTION: "1",
    NEXUS_E2E_MUTATIONS: action === "journeys" ? "1" : "0",
    NEXUS_TEST_PROCESS_TREE: action === "test" ? "1" : "0",
    // Choosing the fixed migrations action is the operator attestation. The
    // rehearsal also proves zero competing source sessions, refuses a schema
    // collision, and removes only its generated fixed-prefix schema.
    NEXUS_MIGRATION_WRITERS_DRAINED: action === "migrations" ? "1" : "0",
    CI: "1",
  };
}

function main() {
  const action = process.argv[2];
  if (!actions.has(action) || process.argv.length !== 3) throw new Error(`Choose one fixed action: ${actionHelp}.`);
  const { testUrl, local } = resolveTestDatabase(process.env, () => parse(readFileSync(new URL("../.env", import.meta.url))));
  const url = validateTestDatabaseUrl(testUrl);
  console.log(`Verification target: ${url.hostname}:${url.port || "5432"}/nexus_test (${action})`);
  const command = guardedCommandPlan(action);
  if (command) {
    const childStatus = executeGuardedCommand(command, {
      action,
      env: createGuardedEnvironment({ processEnvironment: process.env, local, testUrl, action }),
    });
    process.exit(childStatus);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main();
