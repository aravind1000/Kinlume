import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const migrationPath = "prisma/migrations/20260929152000_stream_presence/migration.sql";
const migration = existsSync(migrationPath) ? readFileSync(migrationPath, "utf8") : "";
const manifest = readFileSync("prisma/migrations/release-manifest.json", "utf8");
const rehearsal = readFileSync("scripts/migration-rehearsal.mjs", "utf8");

function model(name: string): string {
  const match = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`));
  if (!match?.[1]) throw new Error(`Missing Prisma model ${name}`);
  return match[1];
}

describe("stream and presence schema", () => {
  it("persists stream leases and per-recipient retention watermarks", () => {
    const lease = model("StreamLease");
    expect(lease).toMatch(/connectionId\s+String\s+@id\s+@db\.Uuid/);
    expect(lease).toMatch(/sessionId\s+String/);
    expect(lease).toMatch(/ipKey\s+String/);
    expect(lease).toMatch(/heartbeatAt\s+DateTime/);
    expect(lease).toMatch(/expiresAt\s+DateTime/);
    expect(lease).toContain("@@index([userId, expiresAt])");
    expect(lease).toContain("@@index([ipKey, expiresAt])");

    const state = model("EngagementStreamState");
    expect(state).toMatch(/recipientId\s+String\s+@id/);
    expect(state).toMatch(/deletedThroughSequence\s+BigInt\s+@default\(0\)/);
    expect(migration).toContain("nexion_track_engagement_event_deletion");
  });

  it("adds only content-free presence and ephemeral typing primitives", () => {
    const presence = model("PresenceState");
    expect(presence).toMatch(/userId\s+String\s+@id/);
    expect(presence).toMatch(/heartbeatAt\s+DateTime/);
    expect(presence).toMatch(/expiresAt\s+DateTime/);
    expect(presence).toContain("@@index([expiresAt])");

    const signal = model("EphemeralSignal");
    expect(signal).toMatch(/sequence\s+BigInt\s+@id\s+@default\(autoincrement\(\)\)/);
    expect(signal).toMatch(/conversationId\s+String/);
    expect(signal).toMatch(/actorId\s+String/);
    expect(signal).toMatch(/clientInstanceKey\s+String/);
    expect(signal).toMatch(/typing\s+Boolean/);
    expect(signal).toMatch(/expiresAt\s+DateTime/);
    expect(signal).not.toMatch(/\b(body|content|payload|message)\b/i);
    expect(signal).toContain("@@index([conversationId, sequence])");
    expect(signal).toContain("@@index([expiresAt, sequence])");
  });

  it("keeps the release manifest and populated-upgrade rehearsal aligned", () => {
    expect(manifest).toContain('"20260929152000_stream_presence"');
    expect(rehearsal).toContain('"20260929152000_stream_presence"');
    expect(rehearsal).toContain("streamPresenceUpgradeInvariantsSql");
  });
});
