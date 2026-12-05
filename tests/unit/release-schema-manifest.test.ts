import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  RELEASE_SCHEMA_MANIFEST,
  RELEASE_SCHEMA_VERSION,
  REQUIRED_DATABASE_MIGRATIONS,
} from "@/lib/db/migration-manifest";

describe("immutable release schema manifest", () => {
  it("pins every checked-in migration in exact order to its literal byte checksum", async () => {
    const migrationsRoot = path.join(process.cwd(), "prisma", "migrations");
    const directories = (await readdir(migrationsRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(RELEASE_SCHEMA_MANIFEST.provider).toBe("postgresql");
    expect(RELEASE_SCHEMA_MANIFEST.schemaVersion).toBe(RELEASE_SCHEMA_VERSION);
    expect(RELEASE_SCHEMA_MANIFEST.migrations.map(({ name }) => name)).toEqual(directories);
    expect([...REQUIRED_DATABASE_MIGRATIONS]).toEqual(directories);
    expect(new Set(directories).size).toBe(directories.length);

    for (const migration of RELEASE_SCHEMA_MANIFEST.migrations) {
      const bytes = await readFile(path.join(migrationsRoot, migration.name, "migration.sql"));
      expect(migration.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(createHash("sha256").update(bytes).digest("hex"), migration.name).toBe(migration.sha256);
    }
  });

  it("pins the Prisma migration lock to PostgreSQL without extra mutable settings", async () => {
    const lock = await readFile(path.join(process.cwd(), "prisma", "migrations", "migration_lock.toml"), "utf8");
    const settings = lock
      .split(/\r?\n/u)
      .map((line) => line.replace(/#.*$/u, "").trim())
      .filter(Boolean);
    expect(settings).toEqual(['provider = "postgresql"']);
  });
});
