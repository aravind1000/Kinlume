import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  moderatedMutationInventory,
  moderationSubjectTypes,
  shouldProjectModeratedSubject,
} from "@/server/services/moderation-operations-service";

describe("moderation operations contract", () => {
  it("covers every production UGC mutation family", () => {
    expect(Object.keys(moderatedMutationInventory).sort()).toEqual([
      "anonymous-introductions",
      "circles-events",
      "connections",
      "constellations",
      "journeys-social",
      "messages",
      "needs-offers-experts",
      "onboarding-profile-graph",
      "opportunities-applications",
      "profiles",
      "reports",
      "signals",
      "upload-metadata",
    ]);
    for (const entries of Object.values(moderatedMutationInventory)) {
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) expect(entry).toMatch(/^\/(?:api|server)\//);
    }
  });

  it("declares typed subjects used by restrictions and never relies on free-form table names", () => {
    expect(moderationSubjectTypes).toEqual(expect.arrayContaining([
      "MESSAGE",
      "PROFILE",
      "CONNECTION_REQUEST",
      "OPPORTUNITY",
      "CIRCLE_POST",
      "EVENT",
      "JOURNEY_POST",
      "CONSTELLATION_MESSAGE",
    ]));
  });

  it("suppresses an exact actively removed subject while preserving other content", () => {
    const restrictions = [{ subjectType: "MESSAGE", subjectId: "message_1", active: true }] as const;
    expect(shouldProjectModeratedSubject("MESSAGE", "message_1", restrictions)).toBe(false);
    expect(shouldProjectModeratedSubject("MESSAGE", "message_2", restrictions)).toBe(true);
    expect(shouldProjectModeratedSubject("CIRCLE_POST", "message_1", restrictions)).toBe(true);
  });

  it("ships the fixed additive migration and registers it for readiness", () => {
    const migration = readFileSync("prisma/migrations/20260929153000_moderation_operations/migration.sql", "utf8");
    const manifest = readFileSync("prisma/migrations/release-manifest.json", "utf8");
    expect(migration).toContain('CREATE TABLE "ModerationCheck"');
    expect(migration).toContain('CREATE TABLE "ModerationEvidence"');
    expect(migration).toContain('CREATE TABLE "ModerationAppeal"');
    expect(migration).toContain('CREATE TABLE "AdminElevation"');
    expect(migration).toContain("moderation_open_appeal_once");
    expect(migration).toContain("moderation_active_restriction_once");
    expect(manifest).toContain('"20260929153000_moderation_operations"');
  });
});
