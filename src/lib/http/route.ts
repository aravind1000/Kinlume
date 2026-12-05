import type { NextRequest } from "next/server";
import { normalizeError } from "./errors";
import { errorResponse } from "./responses";
import { logger } from "@/lib/logging/logger";
import { getSession } from "@/lib/auth/session";
import { requireCurrentLegalAcceptance, requireOnboarding, requireVerified } from "@/lib/auth/authorization";
import {
  isOnboardingPendingRequestAllowed,
  isPendingLegalRequestAllowed,
  isUnverifiedRequestAllowed,
} from "@/lib/auth/access-policy";
import { getEnv } from "@/lib/config/env";
import { enforceCanonicalApiRequest, getRequestTrustContext } from "@/lib/http/request-trust";
import { measureOperation } from "@/lib/observability";
import { updateRequestCorrelation, withRequestCorrelation } from "@/lib/observability/context";
import { routeTemplate } from "@/lib/observability/routes";
import type { OperationAttributes } from "@/lib/observability/registry";

export type RouteContext<TParams extends Record<string, string | string[]> = Record<string, string>> = {
  params: Promise<TParams>;
};

export type RouteHandler<TParams extends Record<string, string | string[]> = Record<string, string>> = (
  request: NextRequest,
  context: RouteContext<TParams>,
) => Promise<Response>;

const SESSION_FREE_HEALTH_PATHS = new Set([
  "/api/health",
  "/api/health/live",
  "/api/health/ready",
]);

const SESSION_FREE_AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/passkeys/login/options",
  "/api/auth/passkeys/login/verify",
  "/api/auth/register",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/verify-email",
]);

function isSessionFreeRequest(request: NextRequest): boolean {
  return (request.method === "GET" && SESSION_FREE_HEALTH_PATHS.has(request.nextUrl.pathname))
    // Payment providers authenticate exact request bytes with HMAC. An
    // unrelated browser cookie must not gate server-to-server event capture.
    || (request.method === "POST" && request.nextUrl.pathname === "/api/billing/webhook")
    || (request.method === "POST" && SESSION_FREE_AUTH_PATHS.has(request.nextUrl.pathname));
}

export function apiRoute<TParams extends Record<string, string | string[]> = Record<string, string>>(
  handler: RouteHandler<TParams>,
): RouteHandler<TParams> {
  return async (request, context) => {
    let requestId = crypto.randomUUID();
    const startedAt = performance.now();
    return withRequestCorrelation(requestId, () => measureOperation("http.request", {
      route: routeTemplate(request.nextUrl.pathname),
      method: request.method as OperationAttributes["method"],
    }, async () => {
    try {
      const trustContext = getRequestTrustContext(request);
      requestId = trustContext.requestId;
      updateRequestCorrelation(requestId);
      enforceCanonicalApiRequest(
        request,
        trustContext,
        new URL(getEnv().NEXT_PUBLIC_APP_URL).origin,
      );
      // Public auth handlers validate their own credentials, tokens, and signup
      // consent. An unrelated existing session must not prevent account access
      // or recovery. Health probes likewise do not require browser identity.
      // Both still pass canonical-origin admission above.
      const session = isSessionFreeRequest(request) ? null : await getSession(request);
      if (session) {
        const pendingLegalAllowed = isPendingLegalRequestAllowed(request.method, request.nextUrl.pathname);
        if (!pendingLegalAllowed) {
          requireCurrentLegalAcceptance(session);
          if (!isUnverifiedRequestAllowed(request.method, request.nextUrl.pathname)) {
            requireVerified(session);
          }
          if (!isOnboardingPendingRequestAllowed(request.method, request.nextUrl.pathname)) {
            requireOnboarding(session);
          }
        }
      }
      const response = await handler(request, context);
      response.headers.set("x-request-id", requestId);
      // High-frequency liveness probes are intentionally omitted from access
      // logs. Readiness and all failed requests remain observable.
      if (request.nextUrl.pathname !== "/api/health/live") {
        logger.info("api.request", {
          requestId,
          method: request.method,
          path: request.nextUrl.pathname,
          status: response.status,
          durationMs: Math.round(performance.now() - startedAt),
        });
      }
      return response;
    } catch (rawError) {
      const error = normalizeError(rawError);
      logger[error.status >= 500 ? "error" : "warn"]("api.request.failed", {
        requestId,
        method: request.method,
        path: request.nextUrl.pathname,
        status: error.status,
        code: error.code,
        durationMs: Math.round(performance.now() - startedAt),
        error: rawError,
      });
      return errorResponse(error, requestId);
    }
    }));
  };
}
