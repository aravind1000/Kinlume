import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { API_ROUTE_TEMPLATES, routeTemplate } from "@/lib/observability/routes";
import { sanitizeOperationAttributes } from "@/lib/observability/registry";
import { createTelemetryRuntime } from "@/lib/observability/runtime";

const sentinel = "private-profile-prompt-sentinel@example.com";

describe("privacy-safe operations telemetry", () => {
  it("maps every API file to a closed route template and unknown paths to one fallback", () => {
    const routes: string[] = [];
    const walk = (directory: string, segments: string[] = []) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(directory, entry.name), [...segments, entry.name]);
        else if (entry.name === "route.ts") routes.push(`/api/${segments.join("/")}`);
      }
    };
    walk(join(process.cwd(), "src/app/api"));
    expect(routes.every((route) => API_ROUTE_TEMPLATES.includes(route))).toBe(true);
    expect(routeTemplate("/api/profile/private-member-id?email=secret@example.com")).toBe("/api/profile/[id]");
    expect(routeTemplate(`/api/circle-posts/${sentinel}/reaction`)).toBe("/api/circle-posts/[id]/reaction");
    expect(routeTemplate(`/api/circle-comments/${sentinel}?body=private`)).toBe("/api/circle-comments/[id]");
    expect(routeTemplate(`/api/unknown/${sentinel}`)).toBe("/api/unknown");
    expect(routeTemplate("https://attacker.example/api/me")).toBe("/api/unknown");
  });

  it("drops unknown attributes and maps unrecognized label values to fixed alternatives", () => {
    const result = sanitizeOperationAttributes("provider.ai", {
      provider: "openai-compatible", prompt: sentinel, model: sentinel,
      email: sentinel, headers: { authorization: sentinel }, error: sentinel,
      outcome: sentinel, route: sentinel, requestId: sentinel,
    });
    expect(result).toEqual({ provider: "openai-compatible", outcome: "unknown", error: "internal" });
    expect(JSON.stringify(result)).not.toContain(sentinel);
  });

  it("captures durations/errors without exception messages or automatic fetch spans", async () => {
    const spans = new InMemorySpanExporter();
    const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const runtime = createTelemetryRuntime({ spanExporter: spans, metricExporter: metrics, testMode: true, sampleRatio: 1 });
    try {
      await expect(runtime.measure("provider.ai", { provider: "openai-compatible" }, async () => {
        throw new DOMException(sentinel, "TimeoutError");
      })).rejects.toThrow(sentinel);
      await runtime.flush();
      const exported = spans.getFinishedSpans();
      expect(exported).toHaveLength(1);
      expect(exported[0]?.name).toBe("provider.ai");
      expect(exported[0]?.attributes).toMatchObject({ outcome: "error", error: "timeout" });
      expect(exported[0]?.events).toEqual([]);
      expect(JSON.stringify(exported.map((span) => ({ attributes: span.attributes, status: span.status, events: span.events })))).not.toContain(sentinel);
      expect(JSON.stringify(metrics.getMetrics())).toContain("nexion.operation.duration");
      expect(JSON.stringify(metrics.getMetrics())).not.toContain(sentinel);
    } finally {
      await runtime.shutdown();
    }
  });

  it("rejects a forged operation name without altering the application operation", async () => {
    const spans = new InMemorySpanExporter();
    const runtime = createTelemetryRuntime({ spanExporter: spans, testMode: true });
    try {
      const result = await runtime.measure(sentinel as "provider.ai", {}, async () => 42);
      expect(result).toBe(42);
      await runtime.flush();
      expect(spans.getFinishedSpans()).toHaveLength(0);
    } finally {
      await runtime.shutdown();
    }
  });
});
