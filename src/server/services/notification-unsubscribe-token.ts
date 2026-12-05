import { createHash } from "node:crypto";
import type { NotificationCategory } from "@prisma/client";
import { EncryptJWT, jwtDecrypt } from "jose";
import { getEnv } from "@/lib/config/env";
import { badRequest } from "@/lib/http/errors";
import {
  NOTIFICATION_CATEGORIES,
  isEssentialNotificationCategory,
} from "./notification-category-registry";

const TOKEN_VERSION = 1 as const;
const TOKEN_TYPE = "nexion-notification-unsubscribe+jwt";
const TOKEN_PURPOSE = "email-unsubscribe";
const TOKEN_AUDIENCE = "notification-preferences";
const MAX_TOKEN_LENGTH = 2_048;
const MAX_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_CLOCK_SKEW_SECONDS = 30;
const safeIdentity = /^[^\u0000-\u001F\u007F]{1,191}$/u;

export type NotificationUnsubscribeScope =
  | Readonly<{ kind: "GLOBAL" }>
  | Readonly<{ kind: "CATEGORY"; category: NotificationCategory }>;

export type NotificationUnsubscribeToken = Readonly<{
  version: typeof TOKEN_VERSION;
  userId: string;
  scope: NotificationUnsubscribeScope;
  revision: bigint;
  issuedAt: Date;
  expiresAt: Date;
}>;

type CreateInput = Readonly<{
  userId: string;
  scope: NotificationUnsubscribeScope;
  revision: bigint;
  issuedAt: Date;
  expiresAt: Date;
}>;

function tokenKey(): Uint8Array {
  return createHash("sha256")
    .update("nexion:notification-unsubscribe:v1\0", "utf8")
    .update(getEnv().AUTH_SECRET, "utf8")
    .digest();
}

function seconds(value: Date): number {
  return Math.floor(value.getTime() / 1_000);
}

function invalidToken() {
  return badRequest("Unsubscribe link is invalid or expired");
}

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function createNotificationUnsubscribeUrl(appOrigin: string, token: string): string {
  let origin: URL;
  try {
    origin = new URL(appOrigin);
  } catch {
    throw new RangeError("Unsubscribe origin is invalid");
  }
  if (
    !["http:", "https:"].includes(origin.protocol)
    || origin.username.length > 0
    || origin.password.length > 0
    || token.length < 1
    || token.length > MAX_TOKEN_LENGTH
    || /[\u0000-\u001F\u007F]/u.test(token)
  ) throw new RangeError("Unsubscribe origin or token is invalid");
  const url = new URL("/notifications/unsubscribe", origin.origin);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

function validNonessentialCategory(value: unknown): value is NotificationCategory {
  return typeof value === "string"
    && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value)
    && !isEssentialNotificationCategory(value as NotificationCategory);
}

export async function createNotificationUnsubscribeToken(input: CreateInput): Promise<string> {
  if (!safeIdentity.test(input.userId) || input.userId.trim() !== input.userId) throw new RangeError("Unsubscribe token user is invalid");
  if (input.revision < 1n) throw new RangeError("Unsubscribe token revision must be positive");
  if (!validDate(input.issuedAt) || !validDate(input.expiresAt)) throw new RangeError("Unsubscribe token timestamps are invalid");
  const lifetime = input.expiresAt.getTime() - input.issuedAt.getTime();
  if (lifetime <= 0 || lifetime > MAX_LIFETIME_MS) throw new RangeError("Unsubscribe token expiry is invalid");
  if (input.scope.kind === "CATEGORY" && isEssentialNotificationCategory(input.scope.category)) {
    throw new RangeError("Essential notification categories cannot be unsubscribed");
  }
  if (input.scope.kind === "CATEGORY" && !validNonessentialCategory(input.scope.category)) {
    throw new RangeError("Unsubscribe token category is invalid");
  }

  return new EncryptJWT({
    v: TOKEN_VERSION,
    p: TOKEN_PURPOSE,
    a: TOKEN_AUDIENCE,
    h: "e",
    r: input.revision.toString(10),
    k: input.scope.kind === "GLOBAL" ? "g" : "c",
    ...(input.scope.kind === "CATEGORY" ? { c: input.scope.category } : {}),
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: TOKEN_TYPE })
    .setSubject(input.userId)
    .setIssuedAt(seconds(input.issuedAt))
    .setExpirationTime(seconds(input.expiresAt))
    .encrypt(tokenKey());
}

export async function readNotificationUnsubscribeToken(token: string, now = new Date()): Promise<NotificationUnsubscribeToken> {
  try {
    if (!validDate(now) || token.length < 1 || token.length > MAX_TOKEN_LENGTH || token.split(".").length !== 5) throw invalidToken();
    const { payload, protectedHeader } = await jwtDecrypt(token, tokenKey(), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      currentDate: now,
      clockTolerance: 0,
    });
    if (
      protectedHeader.typ !== TOKEN_TYPE
      || payload.v !== TOKEN_VERSION
      || payload.p !== TOKEN_PURPOSE
      || payload.a !== TOKEN_AUDIENCE
      || payload.h !== "e"
      || typeof payload.sub !== "string"
      || !safeIdentity.test(payload.sub)
      || payload.sub.trim() !== payload.sub
      || typeof payload.r !== "string"
      || !/^[1-9]\d*$/.test(payload.r)
      || (payload.k !== "g" && payload.k !== "c")
      || typeof payload.iat !== "number"
      || !Number.isSafeInteger(payload.iat)
      || typeof payload.exp !== "number"
      || !Number.isSafeInteger(payload.exp)
    ) throw invalidToken();
    if (payload.k === "g" && payload.c !== undefined) throw invalidToken();
    if (payload.k === "c" && !validNonessentialCategory(payload.c)) throw invalidToken();
    const revision = BigInt(payload.r);
    const nowSeconds = seconds(now);
    if (
      payload.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS
      || payload.exp <= payload.iat
      || (payload.exp - payload.iat) * 1_000 > MAX_LIFETIME_MS
    ) throw invalidToken();

    return {
      version: TOKEN_VERSION,
      userId: payload.sub,
      scope: payload.k === "g"
        ? { kind: "GLOBAL" }
        : { kind: "CATEGORY", category: payload.c as NotificationCategory },
      revision,
      issuedAt: new Date(payload.iat * 1_000),
      expiresAt: new Date(payload.exp * 1_000),
    };
  } catch {
    throw invalidToken();
  }
}
