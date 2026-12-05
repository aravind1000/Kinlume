import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import type { SpanExporter } from "@opentelemetry/sdk-trace";
import { getEnv } from "@/lib/config/env";
import { parseTelemetryHeaders } from "./config";
import { createTelemetryRuntime, type TelemetryRuntime } from "./runtime";
import type { OperationAttributes, OperationName } from "./registry";

const localExporter: SpanExporter = {
  export(spans, callback) {
    for (const span of spans) console.info(JSON.stringify({
      message: "telemetry.span", operation: span.name, attributes: span.attributes,
      traceId: span.spanContext().traceId, spanId: span.spanContext().spanId,
      durationMs: span.duration[0] * 1_000 + span.duration[1] / 1_000_000,
    }));
    callback({ code: 0 });
  },
  shutdown: async () => undefined,
};
const state = globalThis as typeof globalThis & { nexionTelemetry?: TelemetryRuntime };

export function initializeTelemetry(): void {
  if (state.nexionTelemetry || process.env.NEXT_PHASE === "phase-production-build") return;
  const env = getEnv();
  const collector = env.OBSERVABILITY_OTLP_ENDPOINT.replace(/\/$/u, "");
  const options = {
    headers: parseTelemetryHeaders(env.OBSERVABILITY_OTLP_HEADERS),
    timeoutMillis: env.OBSERVABILITY_TIMEOUT_MS, concurrencyLimit: 1,
  };
  state.nexionTelemetry = createTelemetryRuntime({
    spanExporter: env.OBSERVABILITY_PROVIDER === "otlp" ? new OTLPTraceExporter({ ...options, url: `${collector}/v1/traces` }) : localExporter,
    ...(env.OBSERVABILITY_PROVIDER === "otlp" ? { metricExporter: new OTLPMetricExporter({ ...options, url: `${collector}/v1/metrics` }) } : {}),
    sampleRatio: env.OBSERVABILITY_SAMPLE_RATIO, timeoutMs: env.OBSERVABILITY_TIMEOUT_MS,
    intervalMs: env.OBSERVABILITY_EXPORT_INTERVAL_MS, serviceName: env.OBSERVABILITY_SERVICE_NAME,
    serviceVersion: env.DEPLOYMENT_VERSION, environment: env.DEPLOYMENT_ENVIRONMENT,
  });
}
export async function measureOperation<T>(name: OperationName, attributes: OperationAttributes, operation: () => Promise<T>): Promise<T> {
  return state.nexionTelemetry ? state.nexionTelemetry.measure(name, attributes, operation) : operation();
}
export function recordOperationSignal(name: OperationName, attributes: OperationAttributes): void {
  state.nexionTelemetry?.signal(name, attributes);
}
export async function shutdownTelemetry(): Promise<void> {
  const runtime = state.nexionTelemetry;
  state.nexionTelemetry = undefined;
  await runtime?.shutdown();
}
