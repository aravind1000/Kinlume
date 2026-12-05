import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const domainServices = [
  "src/server/services/anonymous-introduction-service.ts",
  "src/server/services/auth-service.ts",
  "src/server/services/circle-membership-service.ts",
  "src/server/services/community-service.ts",
  "src/server/services/connection-service.ts",
  "src/server/services/constellation-service.ts",
  "src/server/services/messaging-service.ts",
  "src/server/services/opportunity-service.ts",
  "src/server/services/referral-service.ts",
] as const;

const source = (path: string) => readFileSync(path, "utf8");

describe("durable engagement architecture", () => {
  it("keeps provider delivery out of domain mutation services", () => {
    for (const path of domainServices) {
      const code = source(path);
      expect(code, path).not.toMatch(/getEmailProvider|EmailProvider/);
    }
  });

  it("routes durable notifications through the transactional outbox helper", () => {
    for (const path of domainServices) {
      const code = source(path);
      expect(code, path).not.toMatch(/\bnotification\.(?:create|createMany)\s*\(/);
    }
  });

  it("does not publish durable changes through best-effort realtime calls", () => {
    for (const path of [
      "src/server/services/connection-service.ts",
      "src/server/services/messaging-service.ts",
    ]) {
      const code = source(path);
      expect(code, path).not.toMatch(/type:\s*"(?:connection\.(?:request|accepted)|message\.(?:created|updated|deleted))"/);
    }
  });

  it("scopes client mutation event keys to the sender and durable conversation container", () => {
    const messaging = source("src/server/services/messaging-service.ts");
    const constellations = source("src/server/services/constellation-service.ts");
    expect(messaging).toContain("`message.${input.action}:${input.conversationId}:${input.actorId}:${operationId}:${recipientId}`");
    expect(constellations).toContain("`constellation.message.created:${constellationId}:${userId}:${input.clientMutationId}:${recipientId}`");
  });
});
