import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse } from "dotenv";
import { ensureLocalEmailQueueKey } from "../../scripts/bootstrap-local-secrets.mjs";

const temporaryRoots = [];

function temporaryRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "nexion-local-secrets-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("local email queue secret bootstrap", () => {
  it("creates one persistent git-ignored development key without exposing it", () => {
    const root = temporaryRoot();
    writeFileSync(path.join(root, ".env"), "DATABASE_URL=postgresql://local/test\n", "utf8");

    const first = ensureLocalEmailQueueKey(root, {});
    const stored = parse(readFileSync(path.join(root, ".env"), "utf8"));
    expect(first).toEqual({ created: true, keyId: stored.EMAIL_QUEUE_KEY_ID });
    expect(Buffer.from(stored.EMAIL_QUEUE_ENCRYPTION_KEY, "base64")).toHaveLength(32);
    expect(stored.EMAIL_QUEUE_DECRYPTION_KEYS).toBe("{}");
    expect(stored.DATABASE_URL).toBe("postgresql://local/test");
    expect(existsSync(path.join(root, ".env.local"))).toBe(false);

    const second = ensureLocalEmailQueueKey(root, {});
    expect(second).toEqual({ created: false, keyId: stored.EMAIL_QUEUE_KEY_ID });
    expect(parse(readFileSync(path.join(root, ".env"), "utf8"))).toEqual(stored);
  });

  it("preserves existing root-file encryption material and unrelated settings byte-for-byte", () => {
    const root = temporaryRoot();
    const configured = Buffer.alloc(32, 7).toString("base64");
    const source = `# Existing settings\nEMAIL_PROVIDER=smtp\nEMAIL_QUEUE_KEY_ID=existing\nEMAIL_QUEUE_ENCRYPTION_KEY="${configured}"\n`;
    writeFileSync(path.join(root, ".env"), source, "utf8");

    expect(ensureLocalEmailQueueKey(root, {})).toEqual({ created: false, keyId: "existing" });
    expect(readFileSync(path.join(root, ".env"), "utf8")).toBe(source);
    expect(existsSync(path.join(root, ".env.local"))).toBe(false);
  });

  it("preserves explicitly configured keys and rejects partial configuration", () => {
    const root = temporaryRoot();
    const configured = Buffer.alloc(32, 5).toString("base64");
    expect(ensureLocalEmailQueueKey(root, { EMAIL_QUEUE_KEY_ID: "explicit", EMAIL_QUEUE_ENCRYPTION_KEY: configured })).toEqual({ created: false, keyId: "explicit" });
    expect(() => ensureLocalEmailQueueKey(root, { EMAIL_QUEUE_KEY_ID: "partial" })).toThrow(/must either both be configured/i);
  });

  it("never runs in production", () => {
    expect(() => ensureLocalEmailQueueKey(temporaryRoot(), { NODE_ENV: "production" })).toThrow(/must not run/i);
  });
});
