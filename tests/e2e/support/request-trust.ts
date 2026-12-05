import { randomUUID } from "node:crypto";
import { isIP } from "node:net";

export function trustedBrowserHeaders(
  clientIp = "198.51.100.1",
  baseURL = process.env.NEXUS_E2E_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000",
): Record<string, string> {
  const url = new URL(baseURL);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("Synthetic edge headers require an HTTP loopback browser origin.");
  }
  if (isIP(clientIp) === 0) throw new Error("Synthetic edge headers require one valid client IP.");
  return {
    "x-forwarded-for": clientIp,
    "x-real-ip": clientIp,
    "x-forwarded-host": url.host,
    "x-forwarded-proto": "http",
    "x-request-id": randomUUID(),
  };
}
