import { isIP } from "node:net";

import { getEnv } from "@/lib/config/env";
import { badRequest } from "@/lib/http/errors";

export type ProxyTrustMode = "none" | "single";

export type RequestTrustContext = Readonly<{
  mode: ProxyTrustMode;
  requestId: string;
  clientIp: string;
  host: string;
  protocol: "http" | "https";
  origin: string;
}>;

const INTERNAL_HEALTH_PATHS = new Set(["/api/health", "/api/health/live", "/api/health/ready"]);
const BROWSER_ORIGIN_EXEMPT_PATHS = new Set(["/api/billing/webhook"]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
type ParseRequestTrustOptions = Readonly<{
  mode: ProxyTrustMode;
  generateRequestId?: () => string;
}>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HOST_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu;
const requestContexts = new WeakMap<Request, { mode: ProxyTrustMode; context: RequestTrustContext }>();

function directContext(
  request: Request,
  mode: ProxyTrustMode,
  generateRequestId: () => string,
): RequestTrustContext {
  const url = new URL(request.url);
  const protocol = url.protocol === "https:" ? "https" : "http";
  const requestId = generateRequestId();
  if (!UUID_PATTERN.test(requestId)) throw new Error("Request ID generator returned an invalid UUID");
  return Object.freeze({
    mode,
    requestId: requestId.toLowerCase(),
    clientIp: "unknown",
    host: url.host.toLowerCase(),
    protocol,
    origin: `${protocol}://${url.host.toLowerCase()}`,
  });
}

function invalidRoutingHeaders(): never {
  throw badRequest("Request routing headers are invalid");
}

function singleHeader(headers: Headers, name: string, maximumLength: number): string {
  const value = headers.get(name);
  if (
    value === null
    || value.length === 0
    || value.length > maximumLength
    || value !== value.trim()
    || value.includes(",")
    || /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalidRoutingHeaders();
  }
  return value;
}

function canonicalIp(value: string): string {
  if (isIP(value) === 0) invalidRoutingHeaders();
  return value.toLowerCase();
}

function canonicalProtocol(value: string): "http" | "https" {
  if (value !== "http" && value !== "https") invalidRoutingHeaders();
  return value;
}

function validHostname(hostname: string): boolean {
  const unwrapped = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  if (isIP(unwrapped) !== 0) return true;
  if (hostname.length > 253 || hostname.endsWith(".")) return false;
  return hostname.split(".").every((label) => HOST_LABEL_PATTERN.test(label));
}

function canonicalHost(value: string, protocol: "http" | "https"): string {
  if (/[/\\@?#]/u.test(value)) invalidRoutingHeaders();
  let parsed: URL;
  try {
    parsed = new URL(`${protocol}://${value}`);
  } catch {
    invalidRoutingHeaders();
  }
  if (
    parsed.username
    || parsed.password
    || parsed.pathname !== "/"
    || parsed.search
    || parsed.hash
    || !validHostname(parsed.hostname)
    || parsed.host.toLowerCase() !== value.toLowerCase()
  ) {
    invalidRoutingHeaders();
  }
  return parsed.host.toLowerCase();
}

function canonicalRequestId(value: string): string {
  if (!UUID_PATTERN.test(value)) invalidRoutingHeaders();
  return value.toLowerCase();
}

function canonicalPort(value: string): string {
  if (!/^[1-9][0-9]{0,4}$/u.test(value)) invalidRoutingHeaders();
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port > 65_535) invalidRoutingHeaders();
  return String(port);
}

function nextSynthesizedHealthContext(
  request: Request,
  url: URL,
  generateRequestId: () => string,
): RequestTrustContext {
  // Next's Node server fills these four X-Forwarded fields even for a direct
  // socket request. The absence of the two edge-only fields is therefore the
  // observable signature of our loopback container probe. This exception is
  // deliberately limited to exact, read-only health paths.
  canonicalIp(singleHeader(request.headers, "x-forwarded-for", 45));
  const protocol = canonicalProtocol(singleHeader(request.headers, "x-forwarded-proto", 5));
  const forwardedHost = canonicalHost(singleHeader(request.headers, "x-forwarded-host", 261), protocol);
  const requestHost = canonicalHost(singleHeader(request.headers, "host", 261), protocol);
  const forwardedPort = canonicalPort(singleHeader(request.headers, "x-forwarded-port", 5));
  const expectedPort = new URL(`${protocol}://${requestHost}`).port || (protocol === "https" ? "443" : "80");
  const requestProtocol = url.protocol === "https:" ? "https" : url.protocol === "http:" ? "http" : null;
  if (forwardedHost !== requestHost || forwardedPort !== expectedPort || protocol !== requestProtocol) {
    invalidRoutingHeaders();
  }
  return directContext(request, "single", generateRequestId);
}

export function parseRequestTrustContext(
  request: Request,
  options: ParseRequestTrustOptions,
): RequestTrustContext {
  const generateRequestId = options.generateRequestId ?? (() => crypto.randomUUID());
  if (options.mode === "none") {
    return directContext(request, "none", generateRequestId);
  }

  const url = new URL(request.url);
  const internalHealthGet = request.method === "GET" && INTERNAL_HEALTH_PATHS.has(url.pathname);
  if (
    internalHealthGet
    && !request.headers.has("forwarded")
    && !request.headers.has("x-real-ip")
    && !request.headers.has("x-request-id")
  ) {
    return nextSynthesizedHealthContext(request, url, generateRequestId);
  }

  // RFC 7239 Forwarded and a multi-hop X-Forwarded chain are intentionally
  // unsupported. The selected edge must overwrite the exact single-hop fields.
  if (request.headers.has("forwarded")) invalidRoutingHeaders();
  const clientIp = canonicalIp(singleHeader(request.headers, "x-forwarded-for", 45));
  if (canonicalIp(singleHeader(request.headers, "x-real-ip", 45)) !== clientIp) {
    invalidRoutingHeaders();
  }
  const protocol = canonicalProtocol(singleHeader(request.headers, "x-forwarded-proto", 5));
  const host = canonicalHost(singleHeader(request.headers, "x-forwarded-host", 261), protocol);
  const requestId = canonicalRequestId(singleHeader(request.headers, "x-request-id", 36));
  return Object.freeze({
    mode: "single",
    requestId,
    clientIp,
    host,
    protocol,
    origin: `${protocol}://${host}`,
  });
}

export function getRequestTrustContext(request: Request): RequestTrustContext {
  const mode = getEnv().TRUST_PROXY_MODE;
  const cached = requestContexts.get(request);
  if (cached?.mode === mode) return cached.context;
  const context = parseRequestTrustContext(request, { mode });
  requestContexts.set(request, { mode, context });
  return context;
}

function invalidRequestOrigin(): never {
  throw badRequest("Request origin is invalid");
}

function sourceOrigin(value: string): string {
  if (value.includes(",") || /[\u0000-\u001f\u007f]/u.test(value)) invalidRequestOrigin();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalidRequestOrigin();
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) invalidRequestOrigin();
  return url.origin;
}

export function enforceCanonicalApiRequest(
  request: Request,
  context: RequestTrustContext,
  canonicalOrigin: string,
): void {
  const url = new URL(request.url);
  const internalHealthGet = request.method === "GET" && INTERNAL_HEALTH_PATHS.has(url.pathname);
  if (!internalHealthGet && context.origin !== canonicalOrigin) invalidRequestOrigin();

  if (SAFE_METHODS.has(request.method)) return;
  const origin = request.headers.get("origin");
  if (origin !== null) {
    if (origin !== canonicalOrigin) invalidRequestOrigin();
    return;
  }
  const referer = request.headers.get("referer");
  if (referer !== null) {
    if (sourceOrigin(referer) !== canonicalOrigin) invalidRequestOrigin();
    return;
  }
  if (!BROWSER_ORIGIN_EXEMPT_PATHS.has(url.pathname)) invalidRequestOrigin();
}
