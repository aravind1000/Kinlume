import { createHash, createHmac } from "node:crypto";

export function deriveDeterministicDemoInvitationCode(secret: string, purpose: string): string {
  return createHmac("sha256", secret)
    .update("nexion-demo-launch-invitation:v1\0", "utf8")
    .update(purpose, "utf8")
    .digest("base64url");
}

export function digestDemoInvitationCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

export function isDisposableMediaSeedTarget(databaseUrl: string | undefined, testDatabaseUrl: string | undefined): boolean {
  if (!databaseUrl || databaseUrl !== testDatabaseUrl) return false;
  try {
    const url = new URL(databaseUrl);
    return ["postgres:", "postgresql:"].includes(url.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      && url.pathname === "/nexus_test"
      && !url.hash
      && [...url.searchParams].every(([key, value]) => key === "schema" && value === "public");
  } catch {
    return false;
  }
}
