import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import {
  LAUNCH_INVITATION_COOKIE,
  LAUNCH_INVITATION_MARKER_COOKIE,
} from "@/lib/auth/launch-invitation-cookie";
import { proxy } from "@/proxy";

describe("signup invitation URL capture", () => {
  it("redirects before rendering, preserves referral attribution, and stores the bearer only in an HttpOnly cookie", () => {
    const invitation = "I".repeat(43);
    const response = proxy(new NextRequest(`https://nexion.example/signup?invite=${invitation}&ref=BUILDER-1`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://nexion.example/signup?ref=BUILDER-1");
    expect(response.headers.get("location")).not.toContain(invitation);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const cookies = response.cookies.getAll();
    expect(cookies.find(({ name }) => name === LAUNCH_INVITATION_COOKIE)?.value).toBe(invitation);
    expect(cookies.find(({ name }) => name === LAUNCH_INVITATION_MARKER_COOKIE)?.value).toBe("1");
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    const markerStart = setCookie.indexOf(`${LAUNCH_INVITATION_MARKER_COOKIE}=1`);
    expect(markerStart).toBeGreaterThan(0);
    expect(setCookie.slice(0, markerStart)).toMatch(/SameSite=strict/i);
    expect(setCookie.slice(markerStart)).toMatch(/SameSite=lax/i);
    expect(setCookie).not.toContain(`invite=${invitation}`);
  });

  it("scrubs malformed bearer values and expires any previously captured invitation", () => {
    const response = proxy(new NextRequest("https://nexion.example/signup?invite=too-short&ref=BUILDER-1", {
      headers: {
        cookie: `${LAUNCH_INVITATION_COOKIE}=${"S".repeat(43)}; ${LAUNCH_INVITATION_MARKER_COOKIE}=1`,
      },
    }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://nexion.example/signup?ref=BUILDER-1");
    expect(response.cookies.get(LAUNCH_INVITATION_COOKIE)?.value).toBe("");
    expect(response.cookies.get(LAUNCH_INVITATION_MARKER_COOKIE)?.value).toBe("");
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).not.toContain("S".repeat(43));
    expect(setCookie).toContain("Max-Age=0");
  });
});
