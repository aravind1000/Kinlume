import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { devNull } from "node:os";
import { fileURLToPath } from "node:url";
import { config as configureDotEnv } from "dotenv";
import { describe, expect, it } from "vitest";

const moduleUrl = new URL("../../scripts/migration-rehearsal.mjs", import.meta.url);
const sentinel = "migration-rehearsal-secret-51c8";
const unrelatedSecret = "must-not-enter-child-environments";
const safeSource = `postgresql://nexus:${sentinel}@127.0.0.1:55432/nexus_test?schema=public`;
const fixedSchema = "nexion_rehearsal_0123456789abcdef0123456789abcdef";

async function subject() {
  return import(moduleUrl.href);
}

function fakeTools() {
  return {
    psql: "C:/PostgreSQL/bin/psql.exe",
    pgDump: "C:/PostgreSQL/bin/pg_dump.exe",
    pgRestore: "C:/PostgreSQL/bin/pg_restore.exe",
  };
}

const scalarOkSteps = new Set([
  "fresh-migration-history",
  "fresh-custom-definitions",
  "conflict-index-rollback",
  "merge-invariants",
  "anonymous-upgrade-invariants",
  "launch-upgrade-invariants",
  "launch-ledger-invariants",
  "durable-engagement-upgrade-invariants",
  "billing-worker-operations-upgrade-invariants",
  "durable-engagement-membership-hardening-invariants",
  "email-dispatch-membership-seal-invariants",
  "email-dispatch-contract-seal-invariants",
  "message-creation-digest-invariants",
  "launch-ledger-final-hardening-invariants",
  "account-deletion-cleanup-invariants",
  "account-deletion-state-guard-invariants",
  "stream-presence-upgrade-invariants",
  "moderation-operations-upgrade-invariants",
  "private-media-preflight-rollback-invariants",
  "sanitized-message-attachments-upgrade-invariants",
  "legacy-media-authorized-read-shape",
  "release-schema-alignment-invariants",
  "conversation-inbox-invariants",
  "conversation-history-clear-invariants",
  "circle-discussion-workflow-invariants",
  "populated-migration-history",
  "populated-custom-definitions",
  "final-schema-invariants",
]);

function successfulOutput(step) {
  if (step.name === "target-schema-preexistence") return "0";
  if (step.name.includes("writer-drain")) return "0";
  if (step.name.includes("snapshot-before") || step.name.includes("snapshot-after")) {
    return step.name.startsWith("inviter-") ? "inviter-fingerprint" : "reward-fingerprint";
  }
  if (scalarOkSteps.has(step.name)) return "ok";
  return "";
}

function executeRecorder(steps) {
  return (step) => {
    steps.push(step);
    return successfulOutput(step);
  };
}

describe("guarded populated migration rehearsal", () => {
  it("uses the operating system null device as an empty dotenv source without loading application settings", () => {
    const environment = { DATABASE_URL: safeSource };
    const result = configureDotEnv({ path: devNull, processEnv: environment, quiet: true });
    expect(result.error).toBeUndefined();
    expect(Object.keys(result.parsed ?? {})).toEqual([]);
    expect(environment).toEqual({ DATABASE_URL: safeSource });
  });

  it("keeps the immutable manifest aligned with every checked-in migration", async () => {
    const { EXPECTED_MIGRATION_NAMES } = await subject();
    const checkedIn = readdirSync(new URL("../../prisma/migrations/", import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(EXPECTED_MIGRATION_NAMES).toEqual(checkedIn);
  });

  it("accepts only exact loopback nexus_test/public and never accepts a caller schema", async () => {
    const { validateSourceDatabaseUrl } = await subject();
    const selected = validateSourceDatabaseUrl(safeSource);
    expect(selected.sourceDatabase).toBe("nexus_test");
    expect(selected.sourceUrl.pathname).toBe("/nexus_test");
    expect(selected.sourceUrl.search).toBe("?schema=public");

    for (const value of [
      `https://nexus:${sentinel}@127.0.0.1:55432/nexus_test`,
      `postgresql://nexus:${sentinel}@db.example:55432/nexus_test`,
      `postgresql://nexus:${sentinel}@127.0.0.1:55432/nexus`,
      `postgresql://nexus:${sentinel}@127.0.0.1:55432/nexus_test?schema=private`,
      `postgresql://nexus:${sentinel}@127.0.0.1:55432/nexus_test?schema=public&host=elsewhere`,
      "not-a-database-url",
    ]) {
      expect(() => validateSourceDatabaseUrl(value)).toThrow(
        "Migration rehearsal requires a loopback PostgreSQL database named nexus_test.",
      );
    }
  });

  it("requires writer-drain attestation before generating or touching scratch schema state", async () => {
    const { runMigrationRehearsal } = await subject();
    let generated = false;
    const steps = [];
    expect(() => runMigrationRehearsal({
      env: { NEXUS_TEST_DATABASE_URL: safeSource },
      root: "D:/nexus",
      tools: fakeTools(),
      generateSchemaName: () => { generated = true; return fixedSchema; },
      execute: executeRecorder(steps),
      onProgress: () => {},
    })).toThrow("Confirm the application writer drain");
    expect(generated).toBe(false);
    expect(steps).toEqual([]);
  });

  it("uses a generated fixed-prefix schema for fresh and populated deploys, then cleans exactly that schema", async () => {
    const { REHEARSAL_CHILD_TIMEOUT_MS, runMigrationRehearsal } = await subject();
    const steps = [];
    const progress = [];
    const summary = runMigrationRehearsal({
      env: {
        NEXUS_TEST_DATABASE_URL: safeSource,
        NEXUS_MIGRATION_WRITERS_DRAINED: "1",
        SENSITIVE_UNRELATED: unrelatedSecret,
        PGHOSTADDR: "203.0.113.10",
        PGSERVICE: unrelatedSecret,
      },
      root: "D:/nexus",
      tools: fakeTools(),
      generateSchemaName: () => fixedSchema,
      execute: executeRecorder(steps),
      onProgress: (message) => progress.push(message),
    });

    expect(summary).toMatchObject({
      sourceDatabase: "nexus_test",
      targetSchema: fixedSchema,
      rollbackPolicy: "forward-fix-only",
      oldImageRollbackVerified: false,
      freshDeployVerified: true,
      populatedUpgradeVerified: true,
      deterministicMergeVerified: true,
      sanitizedMessageAttachmentsUpgradeVerified: true,
      finalSchemaVerified: true,
      prismaSchemaDriftVerified: true,
      cleaned: true,
    });

    const names = steps.map(({ name }) => name);
    expect(names.slice(0, 2)).toEqual(["target-schema-preexistence", "writer-drain-before-rehearsal"]);
    for (const required of [
      "create-rehearsal-schema-fresh",
      "prisma-migrate-deploy-fresh-target",
      "fresh-migration-history",
      "fresh-custom-definitions",
      "prisma-schema-drift-fresh-target",
      "drop-rehearsal-schema-after-fresh",
      "create-rehearsal-schema-populated",
      "apply-private-media-invalid-preflight",
      "private-media-preflight-rollback-invariants",
      "apply-sanitized-message-attachments",
      "legacy-media-authorized-read-shape",
      "apply-circle-discussion-workflows",
      "circle-discussion-workflow-invariants",
      "prisma-migrate-deploy-populated-target",
      "populated-migration-history",
      "populated-custom-definitions",
      "prisma-schema-drift-populated-target",
    ]) expect(names).toContain(required);
    expect(names.at(-1)).toBe("drop-rehearsal-schema-final");
    expect(names.indexOf("fresh-custom-definitions")).toBeLessThan(names.indexOf("drop-rehearsal-schema-after-fresh"));
    expect(names.indexOf("private-media-preflight-rollback-invariants")).toBeLessThan(names.indexOf("apply-sanitized-message-attachments"));
    expect(names.indexOf("legacy-media-authorized-read-shape")).toBeLessThan(names.indexOf("apply-release-schema-alignment"));
    expect(names.indexOf("apply-circle-discussion-workflows")).toBeLessThan(names.indexOf("circle-discussion-workflow-invariants"));
    expect(names.indexOf("circle-discussion-workflow-invariants")).toBeLessThan(names.indexOf("prisma-migrate-deploy-populated-target"));
    const discussionInvariant = steps.find(({ name }) => name === "circle-discussion-workflow-invariants").input;
    expect(discussionInvariant).toContain('"isPinned" OR "isLocked" OR "editedAt" IS NOT NULL');
    expect(discussionInvariant).toContain('"parentId" IS NOT NULL OR "editedAt" IS NOT NULL');
    for (const model of ["CirclePostReaction", "CircleCommentReaction", "CirclePostSave"]) {
      expect(discussionInvariant).toContain(`to_regclass('\"${model}\"') IS NOT NULL`);
    }
    expect(names.indexOf("final-schema-invariants")).toBeLessThan(names.indexOf("prisma-schema-drift-populated-target"));
    const finalInvariant = steps.find(({ name }) => name === "final-schema-invariants").input;
    expect(finalInvariant).toContain('"version" = \'2026-09-29\'');
    expect(finalInvariant).toContain('"version" = \'2026-10-02\'');
    expect(finalInvariant).toContain("ce17396a42fe37a1d6b52e9c815dc2b0d699874407b494767ccb664856bfcf53");
    expect(finalInvariant).toContain("f14419fe6c39c04a998114b40a7288874161f319e9cfd5565d82ec4d2546904b");
    const historicalLaunchInvariant = steps.find(({ name }) => name === "launch-upgrade-invariants").input;
    expect(historicalLaunchInvariant).toContain('(SELECT count(*) FROM "LegalDocumentVersion") = 2');
    expect(historicalLaunchInvariant).not.toContain("2026-10-02");

    const expectedFailures = steps.filter(({ expectedFailure }) => expectedFailure).map(({ name }) => name);
    expect(expectedFailures).toContain("apply-private-media-invalid-preflight");
    expect(steps.find(({ name }) => name === "apply-private-media-invalid-preflight").expectedError)
      .toContain("more than four attachments");

    const targetSteps = steps.filter(({ database }) => database === "target");
    expect(targetSteps.length).toBeGreaterThan(0);
    for (const step of targetSteps) {
      expect(step.env.PGDATABASE).toBe("nexus_test");
      expect(step.env.PGOPTIONS).toContain(`search_path=${fixedSchema},pg_catalog`);
      expect(step.env.SENSITIVE_UNRELATED).toBeUndefined();
      expect(step.env.PGSERVICE).toBeUndefined();
      expect(step.args.join(" ")).not.toContain("postgresql://");
      expect(step.options.shell).toBe(false);
      expect(step.options.timeout).toBe(REHEARSAL_CHILD_TIMEOUT_MS);
    }
    const prismaTargetSteps = targetSteps.filter(({ env }) => env.DATABASE_URL);
    expect(prismaTargetSteps.length).toBeGreaterThan(0);
    expect(prismaTargetSteps.every(({ env }) => new URL(env.DATABASE_URL).searchParams.get("schema") === fixedSchema)).toBe(true);
    expect(prismaTargetSteps.every(({ env }) => env.DOTENV_CONFIG_PATH === devNull)).toBe(true);

    const dropSteps = steps.filter(({ name }) => name.startsWith("drop-rehearsal-schema"));
    expect(dropSteps).toHaveLength(2);
    expect(dropSteps.every(({ input }) => input.includes(`DROP SCHEMA "${fixedSchema}" CASCADE`))).toBe(true);
    expect(dropSteps.every(({ input }) => !input.includes("DROP SCHEMA \"public\""))).toBe(true);
    expect(progress.join("\n")).not.toContain(sentinel);
    expect(progress.join("\n")).not.toContain(unrelatedSecret);
  });

  it("cleans the owned generated schema after a populated-upgrade failure", async () => {
    const { runMigrationRehearsal } = await subject();
    const steps = [];
    expect(() => runMigrationRehearsal({
      env: { NEXUS_TEST_DATABASE_URL: safeSource, NEXUS_MIGRATION_WRITERS_DRAINED: "1" },
      root: "D:/nexus",
      tools: fakeTools(),
      generateSchemaName: () => fixedSchema,
      execute: (step) => {
        steps.push(step);
        if (step.name === "inviter-conflict-snapshot-after") return "mutated";
        return successfulOutput(step);
      },
      onProgress: () => {},
    })).toThrow("aborted referral migration changed its fixture");
    const finalDrop = steps.find(({ name }) => name === "drop-rehearsal-schema-final");
    expect(finalDrop).toBeDefined();
    expect(finalDrop.input).toContain(`DROP SCHEMA "${fixedSchema}" CASCADE`);
  });

  it("refuses a generated schema collision and never adopts or drops it", async () => {
    const { runMigrationRehearsal } = await subject();
    const steps = [];
    expect(() => runMigrationRehearsal({
      env: { NEXUS_TEST_DATABASE_URL: safeSource, NEXUS_MIGRATION_WRITERS_DRAINED: "1" },
      root: "D:/nexus",
      tools: fakeTools(),
      generateSchemaName: () => fixedSchema,
      execute: (step) => { steps.push(step); return step.name === "target-schema-preexistence" ? "1" : ""; },
      onProgress: () => {},
    })).toThrow("already exists");
    expect(steps.map(({ name }) => name)).toEqual(["target-schema-preexistence"]);
  });

  it("executes children shell-free and accepts an expected database error only by signature", async () => {
    const { executeRehearsalStep, REHEARSAL_CHILD_TIMEOUT_MS } = await subject();
    const calls = [];
    const baseStep = {
      name: "safe-step",
      file: "C:/PostgreSQL/bin/psql.exe",
      args: ["-X", "--no-psqlrc"],
      env: { PGPASSWORD: sentinel },
      input: "SELECT 1;",
      options: { cwd: "D:/nexus", shell: false, windowsHide: true },
    };
    const output = executeRehearsalStep(baseStep, {
      spawn: (file, args, options) => {
        calls.push({ file, args, options });
        return { status: 0, stdout: "ok\n", stderr: "" };
      },
    });
    expect(output).toBe("ok");
    expect(calls[0].options.shell).toBe(false);
    expect(calls[0].options.timeout).toBe(REHEARSAL_CHILD_TIMEOUT_MS);
    expect(() => executeRehearsalStep({ ...baseStep, expectedFailure: true, expectedError: "expected-conflict" }, {
      spawn: () => ({ status: 3, stdout: "", stderr: "ERROR: expected-conflict" }),
    })).not.toThrow();
    expect(() => executeRehearsalStep({ ...baseStep, expectedFailure: true, expectedError: "expected-conflict" }, {
      spawn: () => ({ status: 3, stdout: "", stderr: sentinel }),
    })).toThrow("failed for an unexpected reason");
  });

  it("rejects command-line passthrough without printing the supplied secret", () => {
    const child = spawnSync(process.execPath, [fileURLToPath(moduleUrl), "--schema", "public"], {
      encoding: "utf8",
      env: { ...process.env, NEXUS_TEST_DATABASE_URL: safeSource, NEXUS_MIGRATION_WRITERS_DRAINED: "1" },
    });
    expect(child.status).not.toBe(0);
    expect(`${child.stdout}${child.stderr}`).toContain("accepts no arguments");
    expect(`${child.stdout}${child.stderr}`).not.toContain(sentinel);
    expect(`${child.stdout}${child.stderr}`).not.toContain(safeSource);
  });
});
