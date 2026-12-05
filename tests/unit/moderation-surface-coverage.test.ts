import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  moderatedMutationSurfaces,
  moderatedProjectionSurfaces,
} from "@/server/services/moderation-operations-service";

async function source(path: string): Promise<string> {
  return readFile(path, "utf8");
}

describe("moderation surface coverage", () => {
  it("enumerates the complete production UGC writer contract", () => {
    expect(moderatedMutationSurfaces.map(({ key }) => ({ key }))).toEqual([
      { key: "profile.update" },
      { key: "onboarding.complete" },
      { key: "connection.request.create" },
      { key: "connection.introduction.update" },
      { key: "connection.introduction.send" },
      { key: "anonymous-introduction.create" },
      { key: "message.create" },
      { key: "message.update" },
      { key: "need.upsert" },
      { key: "offer.upsert" },
      { key: "expert-profile.upsert" },
      { key: "journey.create" },
      { key: "journey.update" },
      { key: "journey-post.create" },
      { key: "journey-post.update" },
      { key: "signal.create" },
      { key: "signal.update" },
      { key: "signal.repost" },
      { key: "signal-comment.create" },
      { key: "signal-comment.update" },
      { key: "opportunity.create" },
      { key: "opportunity.update" },
      { key: "opportunity-application.create" },
      { key: "opportunity.extract" },
      { key: "circle.create" },
      { key: "circle-post.create" },
      { key: "circle-comment.create" },
      { key: "event.create" },
      { key: "event.update" },
      { key: "human-compiler.propose" },
      { key: "constellation.create" },
      { key: "constellation-message.create" },
      { key: "constellation-task.create" },
      { key: "constellation-notes.update" },
      { key: "profile-avatar.replace" },
      { key: "message-image.stage" },
      { key: "signal-image.stage" },
      { key: "message-attachment-alt-text.attach" },
      { key: "report.create-ungated" },
    ]);
  });

  it("enumerates every read family that must apply active restrictions", () => {
    expect(moderatedProjectionSurfaces.map(({ key }) => ({ key }))).toEqual([
      { key: "profiles" },
      { key: "discovery-and-matches" },
      { key: "messages" },
      { key: "social-and-journeys" },
      { key: "signals" },
      { key: "opportunities" },
      { key: "circles-and-events" },
      { key: "constellations" },
      { key: "search" },
      { key: "agent" },
      { key: "notifications" },
      { key: "durable-stream" },
      { key: "private-media" },
    ]);
  });

  it("removes every legacy boolean moderation writer from product services and routes", async () => {
    const files = [...new Set(moderatedMutationSurfaces.flatMap(({ files }) => files))];
    const legacy: string[] = [];
    for (const file of files) {
      const text = await source(file);
      if (/getModerationProvider\(\)\.checkText|\.allowed\)\s*throw/.test(text)) legacy.push(file);
    }
    expect(legacy, "UGC writers still bypassing evaluate + atomic commit").toEqual([]);
  });

  it("keeps every projection family wired to the shared active-restriction boundary", async () => {
    const missing: string[] = [];
    for (const surface of moderatedProjectionSurfaces) {
      const texts = await Promise.all(surface.files.map(source));
      if (!texts.some((text) => text.includes("moderation-projection-service"))) missing.push(surface.key);
    }
    expect(missing, "Read families without active ContentRestriction projection").toEqual([]);
  });
});
