import { ZodError } from "zod";

export type ApiErrorCode =
  | "BAD_REQUEST"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "RATE_LIMITED"
  | "PLAN_LIMIT_REACHED"
  | "LEGAL_ACCEPTANCE_REQUIRED"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "INTERNAL_ERROR"
  | "PROVIDER_ERROR"
  | "CONTENT_HELD"
  | "ADMIN_REAUTHENTICATION_REQUIRED";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
    public readonly headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, "BAD_REQUEST", message, details);
}

export function unauthenticated(message = "Authentication required"): ApiError {
  return new ApiError(401, "UNAUTHENTICATED", message);
}

export function forbidden(message = "You do not have permission to do that"): ApiError {
  return new ApiError(403, "FORBIDDEN", message);
}

export function notFound(resource = "Resource"): ApiError {
  return new ApiError(404, "NOT_FOUND", `${resource} not found`);
}

export function conflict(message: string): ApiError {
  return new ApiError(409, "CONFLICT", message);
}

export function planLimit(message: string): ApiError {
  return new ApiError(403, "PLAN_LIMIT_REACHED", message);
}

export function legalAcceptanceRequired(): ApiError {
  return new ApiError(403, "LEGAL_ACCEPTANCE_REQUIRED", "Accept the current Terms and Privacy Policy before continuing");
}

export function normalizeError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof ZodError) {
    return new ApiError(502, "PROVIDER_ERROR", "A structured provider response was invalid");
  }
  return new ApiError(500, "INTERNAL_ERROR", "An unexpected error occurred");
}
