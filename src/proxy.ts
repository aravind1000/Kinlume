import { NextResponse, type NextRequest } from "next/server";
import {
  isLaunchInvitationCode,
  LAUNCH_INVITATION_COOKIE,
  LAUNCH_INVITATION_COOKIE_MAX_AGE_SECONDS,
  LAUNCH_INVITATION_MARKER_COOKIE,
} from "@/lib/auth/launch-invitation-cookie";
import { getRequestTrustContext } from "@/lib/http/request-trust";
import { getEnv } from "@/lib/config/env";
import { LOCAL_DOCUMENT_REDIRECT_HEADER } from "@/lib/http/local-document-origin";

const STATIC_DOCUMENT_EXCLUSIONS = new Set([
  "/favicon.ico",
  "/icon.svg",
  "/icon-maskable.svg",
  "/manifest.webmanifest",
  "/robots.txt",
  "/sitemap.xml",
]);

function isSegment(pathname: string, segment: string): boolean {
  return pathname === segment || pathname.startsWith(`${segment}/`);
}

function isDocumentPath(pathname: string): boolean {
  if (isSegment(pathname, "/api") || isSegment(pathname, "/_next")) return false;
  if (STATIC_DOCUMENT_EXCLUSIONS.has(pathname)) return false;
  return true;
}

export function buildContentSecurityPolicy(nonce: string, isDevelopment: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDevelopment ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'",
    `style-src 'self' 'nonce-${nonce}'`,
    // Next DevTools and hot-reloaded CSS create nonce-less style elements.
    // Limit that compatibility exception to elements in development: scripts,
    // style attributes, and the entire production policy remain nonce-strict.
    ...(isDevelopment ? ["style-src-elem 'self' 'unsafe-inline'"] : []),
    "style-src-attr 'none'",
    "img-src 'self' data: blob: https://api.dicebear.com https://images.unsplash.com https://i.pravatar.cc",
    "font-src 'self' data:",
    `connect-src 'self'${isDevelopment ? " ws: http: https:" : ""}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(!isDevelopment ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

function documentResponse(request: NextRequest, localRedirect?: string): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = buildContentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(LOCAL_DOCUMENT_REDIRECT_HEADER);
  if (localRedirect) requestHeaders.set(LOCAL_DOCUMENT_REDIRECT_HEADER, localRedirect);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-cache, no-store, max-age=0, must-revalidate");
  if (localRedirect) response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export function proxy(request: NextRequest) {
  if (!isDocumentPath(request.nextUrl.pathname)) return NextResponse.next();

  let trustContext;
  try {
    trustContext = getRequestTrustContext(request);
  } catch {
    return new NextResponse(null, {
      status: 400,
      headers: { "Cache-Control": "no-store" },
    });
  }

  // Next's development server may normalize request.url to localhost even when
  // the browser used 127.0.0.1. Move documents to the configured origin before
  // forms render; never relax the API's same-origin or CSRF checks.
  if (process.env.NODE_ENV === "development" && (request.method === "GET" || request.method === "HEAD")) {
    const canonical = new URL(getEnv().NEXTAUTH_URL);
    const incomingHost = request.headers.get("host") ?? request.nextUrl.host;
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
    const aliases = [...loopbackHosts].map((host) => `${host}${canonical.port ? `:${canonical.port}` : ""}`);
    if (
      loopbackHosts.has(canonical.hostname)
      && aliases.includes(incomingHost)
      && incomingHost !== canonical.host
      && trustContext.protocol === canonical.protocol.slice(0, -1)
    ) {
      const destination = new URL(canonical.origin);
      destination.pathname = request.nextUrl.pathname;
      destination.search = request.nextUrl.search;
      // The renderer preserves absolute redirect URLs. Proxy redirects normalize
      // both loopback names to localhost and would otherwise become a loop.
      return documentResponse(request, destination.toString());
    }
  }

  const invitation = request.nextUrl.searchParams.get("invite");
  if (invitation === null) return documentResponse(request);

  const cleanUrl = request.nextUrl.clone();
  cleanUrl.searchParams.delete("invite");
  const response = NextResponse.redirect(cleanUrl);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  const secure = trustContext.protocol === "https";

  if (isLaunchInvitationCode(invitation)) {
    response.cookies.set({
      name: LAUNCH_INVITATION_COOKIE,
      value: invitation,
      httpOnly: true,
      sameSite: "strict",
      secure,
      path: "/api/auth/register",
      maxAge: LAUNCH_INVITATION_COOKIE_MAX_AGE_SECONDS,
    });
    response.cookies.set({
      name: LAUNCH_INVITATION_MARKER_COOKIE,
      value: "1",
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      maxAge: LAUNCH_INVITATION_COOKIE_MAX_AGE_SECONDS,
    });
  } else {
    response.cookies.set({
      name: LAUNCH_INVITATION_COOKIE,
      value: "",
      httpOnly: true,
      sameSite: "strict",
      secure,
      path: "/api/auth/register",
      expires: new Date(0),
      maxAge: 0,
    });
    response.cookies.set({
      name: LAUNCH_INVITATION_MARKER_COOKIE,
      value: "",
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      expires: new Date(0),
      maxAge: 0,
    });
  }

  return response;
}

export const config = {
  matcher: ["/((?!api(?:/|$)|_next(?:/|$)|favicon\\.ico$|icon(?:-maskable)?\\.svg$|manifest\\.webmanifest$|robots\\.txt$|sitemap\\.xml$).*)"],
};
