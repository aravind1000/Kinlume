import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/app/notifications/unsubscribe/page.tsx", "utf8");
const client = readFileSync("src/components/nexus/notification-unsubscribe.tsx", "utf8");
const route = readFileSync("src/app/api/notifications/unsubscribe/route.ts", "utf8");
const config = readFileSync("next.config.ts", "utf8");

describe("scanner-safe notification unsubscribe surface", () => {
  it("renders a generic GET page and reads the opaque token only from the client fragment", () => {
    expect(page).not.toMatch(/searchParams|token=/);
    expect(client).toMatch(/window\.location\.hash/);
    expect(client).toMatch(/history\.replaceState/);
    expect(client).not.toMatch(/URLSearchParams\(window\.location\.search/);
  });

  it("mutates only through a strict same-origin POST and does not authenticate through the fragment", () => {
    expect(route).toMatch(/export const POST/);
    expect(route).not.toMatch(/export const GET/);
    expect(route).toMatch(/enforceSameOrigin/);
    expect(route).toMatch(/unsubscribeNotificationEmail/);
  });

  it("sets no-store and no-referrer specifically on the public confirmation page", () => {
    expect(config).toMatch(/source:\s*["']\/notifications\/unsubscribe["']/);
    expect(config).toMatch(/Referrer-Policy["']?,\s*value:\s*["']no-referrer/);
    expect(config).toMatch(/Cache-Control["']?,\s*value:\s*["'][^"']*no-store/);
  });
});
