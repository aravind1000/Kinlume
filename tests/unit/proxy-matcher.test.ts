import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import nextConfig from "../../next.config";
import { config } from "@/proxy";

function matches(url: string, headers?: Record<string, string>): boolean {
  return unstable_doesMiddlewareMatch({ config, nextConfig, url, headers });
}

it.each(["/", "/login", "/signup", "/discover", "/notifications/unsubscribe", "/profiles/alice.smith"])(
  "runs the document nonce proxy for %s",
  (url) => expect(matches(url)).toBe(true),
);

it.each(["/api/me", "/api/health/live", "/_next/static/chunk.js", "/_next/image?url=%2Ficon.svg", "/icon.svg", "/icon-maskable.svg", "/manifest.webmanifest"])(
  "does not run the document nonce proxy for %s",
  (url) => expect(matches(url)).toBe(false),
);

it("does not let a caller-supplied prefetch hint skip request parsing", () => {
  expect(matches("/discover", {
    purpose: "prefetch",
    "next-router-prefetch": "1",
  })).toBe(true);
});
