import checkedInManifest from "../../../prisma/migrations/release-manifest.json";

export const RELEASE_SCHEMA_VERSION = "2026-10-03.kinlume.2" as const;

const sha256 = /^[0-9a-f]{64}$/u;
const migrationName = /^[0-9]{4,14}_[a-z0-9_]+$/u;

function compileReleaseManifest(input: typeof checkedInManifest) {
  if (input.schemaVersion !== RELEASE_SCHEMA_VERSION || input.provider !== "postgresql") {
    throw new Error("Invalid checked-in release schema manifest identity");
  }
  const seen = new Set<string>();
  const migrations = input.migrations.map((entry) => {
    if (!migrationName.test(entry.name) || !sha256.test(entry.sha256) || seen.has(entry.name)) {
      throw new Error("Invalid checked-in release migration manifest");
    }
    seen.add(entry.name);
    return Object.freeze({ name: entry.name, sha256: entry.sha256 });
  });
  if (migrations.length === 0) throw new Error("Release migration manifest cannot be empty");
  return Object.freeze({
    schemaVersion: RELEASE_SCHEMA_VERSION,
    provider: "postgresql" as const,
    migrations: Object.freeze(migrations),
  });
}

/** Exact migrations and literal byte checksums admitted by this release. */
export const RELEASE_SCHEMA_MANIFEST = compileReleaseManifest(checkedInManifest);

export const REQUIRED_DATABASE_MIGRATIONS = Object.freeze(
  RELEASE_SCHEMA_MANIFEST.migrations.map(({ name }) => name),
);

export const LATEST_REQUIRED_DATABASE_MIGRATION = REQUIRED_DATABASE_MIGRATIONS.at(-1)!;
