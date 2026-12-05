import type { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/config/env";

export const PASSKEY_CHALLENGE_SECONDS = 300;
export type PasskeyCeremony = "REGISTER" | "AUTHENTICATE";
const names = { REGISTER: "kinlume_passkey_register", AUTHENTICATE: "kinlume_passkey_login" } as const;

export function readPasskeyCookie(request: NextRequest, purpose: PasskeyCeremony): string | undefined {
  return request.cookies.get(names[purpose])?.value;
}

export function setPasskeyCookie(response: NextResponse, purpose: PasskeyCeremony, token: string | null): void {
  response.cookies.set(names[purpose], token ?? "", {
    httpOnly: true,
    secure: getEnv().NODE_ENV === "production" || new URL(getEnv().NEXT_PUBLIC_APP_URL).protocol === "https:",
    sameSite: "strict",
    path: "/api/auth/passkeys",
    maxAge: token ? PASSKEY_CHALLENGE_SECONDS : 0,
  });
  response.headers.set("cache-control", "private, no-store");
}
