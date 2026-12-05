import { ROOT_CONTEXT, SpanStatusCode, trace } from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, SimpleSpanProcessor, TraceIdRatioBasedSampler, TracerProvider, type SpanExporter } from "@opentelemetry/sdk-trace";
import { MeterProvider, PeriodicExportingMetricReader, type PushMetricExporter } from "@opentelemetry/sdk-metrics";
import { operationContext } from "./context";
import { errorCategory, isOperationName, sanitizeOperationAttributes, type OperationAttributes, type OperationName } from "./registry";

export type TelemetryOptions = Readonly<{
  spanExporter: SpanExporter;
  metricExporter?: PushMetricExporter;
  sampleRatio?: number;
  serviceName?: string;
  serviceVersion?: string;
  environment?: "development" | "test" | "staging" | "production";
  intervalMs?: number;
  timeoutMs?: number;
  testMode?: boolean;
}>;

let lastWarningAt = 0;
export function warnTelemetryUnavailable(): void {
  const now = Date.now();
  if (now - lastWarningAt < 60_000) return;
  lastWarningAt = now;
  // Never serialize an exporter error: it may contain headers or the endpoint.
  console.warn(JSON.stringify({ level: "warn", message: "telemetry.export.unavailable", timestamp: new Date(now).toISOString() }));
}

function guardedSpanExporter(exporter: SpanExporter): SpanExporter {
  return {
    export(spans, callback) {
      try {
        exporter.export(spans, (result) => {
          if (result.code !== 0) warnTelemetryUnavailable();
          callback({ code: result.code });
        });
      } catch {
        warnTelemetryUnavailable();
        callback({ code: 1 });
      }
    },
    shutdown: async () => { await exporter.shutdown().catch(() => warnTelemetryUnavailable()); },
  };
}

function guardedMetricExporter(exporter: PushMetricExporter): PushMetricExporter {
  return {
    export(metrics, callback) {
      try {
        exporter.export(metrics, (result) => {
          if (result.code !== 0) warnTelemetryUnavailable();
          callback({ code: result.code });
        });
      } catch {
        warnTelemetryUnavailable();
        callback({ code: 1 });
      }
    },
    forceFlush: async () => { await exporter.forceFlush().catch(() => warnTelemetryUnavailable()); },
    shutdown: async () => { await exporter.shutdown().catch(() => warnTelemetryUnavailable()); },
    ...(exporter.selectAggregationTemporality ? { selectAggregationTemporality: exporter.selectAggregationTemporality.bind(exporter) } : {}),
  };
}

function safeResourceValue(value: string | undefined, fallback: string): string {
  return value && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u.test(value) ? value : fallback;
}

export function createTelemetryRuntime(options: TelemetryOptions) {
  const timeout = Math.max(100, Math.min(options.timeoutMs ?? 2_000, 4_000));
  const resource = resourceFromAttributes({
    "service.name": safeResourceValue(options.serviceName, "nexion"),
    "service.version": safeResourceValue(options.serviceVersion, "development"),
    "deployment.environment.name": ["development", "test", "staging", "production"].includes(options.environment ?? "") ? options.environment! : "development",
  });
  const spans = new TracerProvider({
    resource,
    sampler: new TraceIdRatioBasedSampler(Math.max(0, Math.min(options.sampleRatio ?? 0.1, 1))),
    spanLimits: { attributeCountLimit: 10, attributeValueLengthLimit: 128, eventCountLimit: 0, linkCountLimit: 0 },
    spanProcessors: [options.testMode
      ? new SimpleSpanProcessor({ exporter: guardedSpanExporter(options.spanExporter) })
      : new BatchSpanProcessor({ exporter: guardedSpanExporter(options.spanExporter), maxQueueSize: 512, maxExportBatchSize: 64, scheduledDelayMillis: options.intervalMs ?? 10_000, exportTimeoutMillis: timeout })],
  });
  const metrics = new MeterProvider({
    resource,
    views: [{ instrumentName: "nexion.*", aggregationCardinalityLimit: 2048 }],
    readers: options.metricExporter ? [new PeriodicExportingMetricReader({
      exporter: guardedMetricExporter(options.metricExporter), exportIntervalMillis: options.intervalMs ?? 10_000, exportTimeoutMillis: timeout,
    })] : [],
  });
  // Providers remain private to this module. Registering them globally would
  // export Next's raw URL/fetch spans, including provider URLs and query data.
  const tracer = spans.getTracer("nexion.operations", "1");
  const meter = metrics.getMeter("nexion.operations", "1");
  const count = meter.createCounter("nexion.operation.count");
  const duration = meter.createHistogram("nexion.operation.duration", { unit: "ms" });
  const signals = meter.createCounter("nexion.signal.count");

  async function measure<T>(name: OperationName, attributes: OperationAttributes, operation: () => Promise<T>): Promise<T> {
    if (!isOperationName(name)) return operation();
    const safeAttributes = sanitizeOperationAttributes(name, attributes);
    const parent = operationContext.getStore();
    const context = parent?.span ? trace.setSpan(ROOT_CONTEXT, parent.span) : ROOT_CONTEXT;
    const span = tracer.startSpan(name, { attributes: safeAttributes }, context);
    const startedAt = performance.now();
    let outcome = "success";
    let error = "none";
    return operationContext.run({ ...parent, span }, async () => {
      try {
        const result = await operation();
        if (result instanceof Response) {
          safeAttributes.status = `${Math.floor(result.status / 100)}xx`;
          if (result.status >= 400) { outcome = "error"; error = errorCategory({ status: result.status }); }
        } else if (name === "health.readiness" && result && typeof result === "object" && "ready" in result && result.ready === false) {
          outcome = "error"; error = "unavailable";
        }
        return result;
      } catch (caught) {
        outcome = "error";
        error = errorCategory(caught);
        throw caught;
      } finally {
        const finalAttributes = sanitizeOperationAttributes(name, { ...safeAttributes, outcome, error });
        try {
          span.setAttributes(finalAttributes);
          span.setStatus({ code: outcome === "error" ? SpanStatusCode.ERROR : SpanStatusCode.OK });
          span.end();
          // Metrics are unsampled, including failures that head sampling drops.
          count.add(1, { operation: name, ...finalAttributes });
          duration.record(Math.max(0, performance.now() - startedAt), { operation: name, ...finalAttributes });
        } catch { warnTelemetryUnavailable(); }
      }
    });
  }
  function signal(name: OperationName, attributes: OperationAttributes): void {
    try {
      if (isOperationName(name)) signals.add(1, { operation: name, ...sanitizeOperationAttributes(name, attributes) });
    } catch { warnTelemetryUnavailable(); }
  }
  async function boundedShutdown(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([spans.shutdown(), metrics.shutdown({ timeoutMillis: timeout })]),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, 4_500); timer.unref(); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  }
  return {
    measure, signal,
    flush: async () => { await Promise.allSettled([spans.forceFlush({ timeoutMillis: timeout }), metrics.forceFlush({ timeoutMillis: timeout })]); },
    shutdown: boundedShutdown,
  };
}

export type TelemetryRuntime = ReturnType<typeof createTelemetryRuntime>;
