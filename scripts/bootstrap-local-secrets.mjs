import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));
const KEY_ID = "EMAIL_QUEUE_KEY_ID";
const KEY_MATERIAL = "EMAIL_QUEUE_ENCRYPTION_KEY";

function readEnvironmentFile(filePath) {
  if (!existsSync(filePath)) return { source: "", values: {} };
  const stat = lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Refusing to use non-regular local environment file: ${filePath}`);
  const source = readFileSync(filePath, "utf8");
  return { source, values: parse(source) };
}

function nonempty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function setEnvironmentValue(source, key, value) {
  const line = `${key}="${value}"`;
  const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
  if (pattern.test(source)) return source.replace(pattern, line);
  const separator = source && !source.endsWith("\n") ? "\n" : "";
  return `${source}${separator}${line}\n`;
}

export function ensureLocalEmailQueueKey(root = applicationRoot, processEnvironment = process.env) {
  if (processEnvironment.NODE_ENV === "production") {
    throw new Error("Local secret bootstrap must not run with NODE_ENV=production.");
  }
  const envPath = path.join(root, ".env");
  const base = readEnvironmentFile(envPath);
  const keyId = nonempty(processEnvironment[KEY_ID]) ?? nonempty(base.values[KEY_ID]);
  const keyMaterial = nonempty(processEnvironment[KEY_MATERIAL]) ?? nonempty(base.values[KEY_MATERIAL]);

  if (Boolean(keyId) !== Boolean(keyMaterial)) {
    throw new Error(`${KEY_ID} and ${KEY_MATERIAL} must either both be configured or both be absent.`);
  }
  if (keyId && keyMaterial) return { created: false, keyId };

  mkdirSync(root, { recursive: true });
  const generatedId = `local-${randomBytes(8).toString("hex")}`;
  const generatedKey = randomBytes(32).toString("base64");
  let next = setEnvironmentValue(base.source, KEY_ID, generatedId);
  next = setEnvironmentValue(next, KEY_MATERIAL, generatedKey);
  next = setEnvironmentValue(next, "EMAIL_QUEUE_DECRYPTION_KEYS", "{}");
  writeFileSync(envPath, next, { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") chmodSync(envPath, 0o600);
  return { created: true, keyId: generatedId };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = ensureLocalEmailQueueKey();
    if (result.created) console.log("Created a persistent development-only email queue key in the git-ignored .env file.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Local email queue secret bootstrap failed.");
    process.exitCode = 1;
  }
}
