import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { getEnv } from "@/lib/config/env";
import { badRequest } from "@/lib/http/errors";

const CURSOR_VERSION = 1 as const;
const CURSOR_TYPE = "nexion-event-stream-cursor+jwt";
const MAX_CURSOR_LENGTH = 2_048;
const MAX_CLOCK_SKEW_SECONDS = 30;
const MAX_CURSOR_LIFETIME_MS = 7 * 24 * 60 * 60 * 1_000;
const safeIdentity = /^[^\u0000-\u001F\u007F]{1,255}$/u;

export type EventStreamCursor = Readonly<{
  version: typeof CURSOR_VERSION;
  userId: string;
  scope: string;
  sequence: bigint;
  issuedAt: Date;
  expiresAt: Date;
}>;

type CreateCursorInput = Readonly<{
  userId: string;
  scope: string;
  sequence: bigint;
  issuedAt: Date;
  expiresAt: Date;
}>;

type ReadCursorOptions = Readonly<{
  userId: string;
  scope: string;
  now: Date;
  highWaterSequence: bigint;
}>;

function cursorKey(): Uint8Array {
  return createHash("sha256")
    .update("nexion:event-stream-cursor:v1\0", "utf8")
    .update(getEnv().AUTH_SECRET, "utf8")
    .digest();
}

function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function assertIdentity(value: string, name: string): void {
  if (!safeIdentity.test(value) || value.trim() !== value) {
    throw new RangeError(`Event stream cursor ${name} is invalid`);
  }
}

function seconds(value: Date): number {
  return Math.floor(value.getTime() / 1_000);
}

function invalidCursor() {
  return badRequest("Stream cursor is invalid or expired");
}

export async function createEventStreamCursor(input: CreateCursorInput): Promise<string> {
  assertIdentity(input.userId, "user");
  assertIdentity(input.scope, "scope");
  if (input.sequence < 0n) throw new RangeError("Event stream cursor sequence must be nonnegative");
  if (!validDate(input.issuedAt) || !validDate(input.expiresAt)) throw new RangeError("Event stream cursor timestamps are invalid");
  const lifetime = input.expiresAt.getTime() - input.issuedAt.getTime();
  if (lifetime <= 0 || lifetime > MAX_CURSOR_LIFETIME_MS) {
    throw new RangeError("Event stream cursor expiry is invalid");
  }

  return new EncryptJWT({
    v: CURSOR_VERSION,
    s: input.scope,
    q: input.sequence.toString(10),
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: CURSOR_TYPE })
    .setSubject(input.userId)
    .setIssuedAt(seconds(input.issuedAt))
    .setExpirationTime(seconds(input.expiresAt))
    .encrypt(cursorKey());
}

export async function readEventStreamCursor(token: string, options: ReadCursorOptions): Promise<EventStreamCursor> {
  try {
    assertIdentity(options.userId, "user");
    assertIdentity(options.scope, "scope");
    if (!validDate(options.now) || options.highWaterSequence < 0n) throw invalidCursor();
    if (token.length < 1 || token.length > MAX_CURSOR_LENGTH || token.split(".").length !== 5) throw invalidCursor();

    const { payload, protectedHeader } = await jwtDecrypt(token, cursorKey(), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      currentDate: options.now,
      clockTolerance: 0,
    });
    if (
      protectedHeader.typ !== CURSOR_TYPE
      || payload.v !== CURSOR_VERSION
      || payload.sub !== options.userId
      || payload.s !== options.scope
      || typeof payload.q !== "string"
      || !/^(0|[1-9]\d*)$/.test(payload.q)
      || typeof payload.iat !== "number"
      || !Number.isSafeInteger(payload.iat)
      || typeof payload.exp !== "number"
      || !Number.isSafeInteger(payload.exp)
    ) throw invalidCursor();

    const sequence = BigInt(payload.q);
    const nowSeconds = seconds(options.now);
    if (
      sequence > options.highWaterSequence
      || payload.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS
      || payload.exp <= payload.iat
      || (payload.exp - payload.iat) * 1_000 > MAX_CURSOR_LIFETIME_MS
    ) throw invalidCursor();

    return {
      version: CURSOR_VERSION,
      userId: payload.sub,
      scope: payload.s,
      sequence,
      issuedAt: new Date(payload.iat * 1_000),
      expiresAt: new Date(payload.exp * 1_000),
    };
  } catch {
    throw invalidCursor();
  }
}
