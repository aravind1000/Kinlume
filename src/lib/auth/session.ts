import { SignJWT, jwtVerify } from "jose";
import type { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/config/env";
import { unauthenticated } from "@/lib/http/errors";
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "@/lib/legal";
import { hashOpaqueToken } from "./tokens";
import { prisma } from "@/lib/db/prisma";
import { cookies } from "next/headers";
import type { Prisma } from "@prisma/client";

export const SESSION_COOKIE = "nexus_session";
const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 14;
const requestSessionCache = new WeakMap<NextRequest, Promise<SessionIdentity | null>>();

export type SessionRole = "USER" | "MODERATOR" | "ADMIN";

export type SessionTokenIdentity = {
  userId: string;
  role: SessionRole;
  emailVerified: boolean;
  onboardingCompleted: boolean;
};

export type SessionIdentity = SessionTokenIdentity & {
  sessionId: string;
  legalAcceptanceCurrent: boolean;
};

function secret(): Uint8Array {
  return new TextEncoder().encode(getEnv().AUTH_SECRET);
}

export async function createSessionToken(identity: SessionTokenIdentity): Promise<string> {
  return new SignJWT({
    role: identity.role,
    emailVerified: identity.emailVerified,
    onboardingCompleted: identity.onboardingCompleted,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(identity.userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DURATION_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(secret());
}

export async function readSessionToken(token: string): Promise<SessionTokenIdentity | null> {
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    if (
      !payload.sub ||
      !["USER", "MODERATOR", "ADMIN"].includes(String(payload.role)) ||
      typeof payload.emailVerified !== "boolean" ||
      typeof payload.onboardingCompleted !== "boolean"
    ) {
      return null;
    }
    return {
      userId: payload.sub,
      role: payload.role as SessionRole,
      emailVerified: payload.emailVerified,
      onboardingCompleted: payload.onboardingCompleted,
    };
  } catch {
    return null;
  }
}

export async function resolveSessionToken(token: string | undefined): Promise<SessionIdentity | null> {
  if (!token) return null;
  const identity = await readSessionToken(token);
  if (!identity) return null;

  const persisted = await prisma.session.findUnique({
    where: { sessionToken: hashOpaqueToken(token) },
    select: {
      id: true,
      expires: true,
      user: {
        select: {
          id: true,
          role: true,
          status: true,
          emailVerifiedAt: true,
          onboardingCompleted: true,
          adultEligibilityConfirmedAt: true,
          legalAcceptances: {
            where: {
              documentVersion: {
                OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map((document) => ({
                  kind: document.kind,
                  version: document.version,
                })),
              },
            },
            select: {
              documentVersion: {
                select: {
                  kind: true,
                  version: true,
                  contentHash: true,
                  effectiveAt: true,
                },
              },
            },
          },
        },
      },
    },
  });
  if (!persisted || persisted.expires <= new Date() || persisted.user.status !== "ACTIVE") return null;
  const legalAcceptanceCurrent = persisted.user.adultEligibilityConfirmedAt !== null
    && Object.values(CURRENT_LEGAL_DOCUMENTS).every((currentDocument) =>
      persisted.user.legalAcceptances.some(({ documentVersion }) =>
        documentVersion.kind === currentDocument.kind
        && hasCurrentLegalDocumentIdentity(documentVersion),
      ),
    );
  return {
    sessionId: persisted.id,
    userId: persisted.user.id,
    role: persisted.user.role,
    legalAcceptanceCurrent,
    emailVerified: persisted.user.emailVerifiedAt !== null,
    onboardingCompleted: persisted.user.onboardingCompleted,
  };
}

export async function getSession(request: NextRequest): Promise<SessionIdentity | null> {
  const cached = requestSessionCache.get(request);
  if (cached) return cached;
  const resolved = resolveSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  requestSessionCache.set(request, resolved);
  return resolved;
}

/** Server Component resolver. Never use its result as a substitute for route-level authorization. */
export async function getServerSession(): Promise<SessionIdentity | null> {
  const cookieStore = await cookies();
  return resolveSessionToken(cookieStore.get(SESSION_COOKIE)?.value);
}

export async function requireSession(request: NextRequest): Promise<SessionIdentity> {
  const session = await getSession(request);
  if (!session) throw unauthenticated();
  return session;
}

export function setSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: getEnv().NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_DURATION_SECONDS,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: getEnv().NODE_ENV === "production",
    path: "/",
    expires: new Date(0),
  });
}

export async function persistSession(userId: string, token: string, db: Pick<Prisma.TransactionClient, "session"> = prisma): Promise<void> {
  await db.session.create({
    data: {
      userId,
      sessionToken: hashOpaqueToken(token),
      expires: new Date(Date.now() + SESSION_DURATION_SECONDS * 1_000),
    },
  });
}

export async function revokeSession(request: NextRequest): Promise<void> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return;
  await prisma.session.deleteMany({ where: { sessionToken: hashOpaqueToken(token) } });
}
