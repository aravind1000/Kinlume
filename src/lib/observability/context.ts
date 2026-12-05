import { AsyncLocalStorage } from "node:async_hooks";
import type { Span } from "@opentelemetry/api";

type Correlation = Readonly<{ requestId?: string; span?: Span }>;
export const operationContext = new AsyncLocalStorage<Correlation>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export function withRequestCorrelation<T>(requestId: string, operation: () => T): T {
  const current = operationContext.getStore();
  return operationContext.run({ ...current, requestId: uuid.test(requestId) ? requestId.toLowerCase() : undefined }, operation);
}
export function updateRequestCorrelation(requestId: string): void {
  const current = operationContext.getStore();
  if (current && uuid.test(requestId)) operationContext.enterWith({ ...current, requestId: requestId.toLowerCase() });
}
export function currentCorrelation(): Readonly<{ requestId?: string; traceId?: string; spanId?: string }> {
  const current = operationContext.getStore();
  const span = current?.span?.spanContext();
  return {
    ...(current?.requestId ? { requestId: current.requestId } : {}),
    ...(span && span.traceId !== "0".repeat(32) ? { traceId: span.traceId, spanId: span.spanId } : {}),
  };
}
