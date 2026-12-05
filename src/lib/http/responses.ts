import { NextResponse } from "next/server";
import type { ApiError } from "./errors";

export type ApiSuccess<T> = {
  data: T;
  meta?: Readonly<Record<string, unknown>>;
};

export function ok<T>(
  data: T,
  init?: ResponseInit & { meta?: Readonly<Record<string, unknown>> },
): NextResponse<ApiSuccess<T>> {
  const { meta, ...responseInit } = init ?? {};
  return NextResponse.json({ data, ...(meta ? { meta } : {}) }, responseInit);
}

export function created<T>(data: T): NextResponse<ApiSuccess<T>> {
  return ok(data, { status: 201 });
}

export function errorResponse(error: ApiError, requestId: string): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
        requestId,
      },
    },
    { status: error.status, headers: { ...error.headers, "x-request-id": requestId } },
  );
}
