import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const API_ROOT = path.resolve(process.cwd(), "src", "app", "api");

async function findRouteFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return findRouteFiles(absolute);
    return entry.isFile() && entry.name === "route.ts" ? [absolute] : [];
  }));
  return nested.flat();
}

function relative(file: string): string {
  return path.relative(process.cwd(), file).replaceAll("\\", "/");
}

function wrappedHandlerCount(source: string): number {
  const directlyWrapped = source.match(
    /export\s+const\s+(?:GET|POST|PUT|PATCH|DELETE)(?:\s*:\s*RouteHandler(?:<[^>]+>)?)?\s*=\s*apiRoute(?:<[^>]+>)?\s*\(/g,
  ) ?? [];
  const wrappedBindings = new Set([...source.matchAll(
    /\bconst\s+(\w+)\s*=\s*apiRoute(?:<[^>]+>)?\s*\(/g,
  )].map((match) => match[1]));
  // A response-header decorator may run after apiRoute so failures receive the
  // same headers. Admit only wrappers that return that exact guarded response.
  const headerDecorated = [...source.matchAll(
    /export\s+const\s+(?:GET|POST|PUT|PATCH|DELETE)(?:\s*:\s*RouteHandler(?:<[^>]+>)?)?\s*=\s*async\s*\(request,\s*context\)\s*=>\s*\{\s*const\s+response\s*=\s*await\s+(\w+)\(request,\s*context\);\s*(?:response\.headers\.set\("[^"\n]+",\s*"[^"\n]*"\);\s*)+return\s+response;\s*\};/g,
  )].filter((match) => wrappedBindings.has(match[1]));
  // A local factory is valid only if its complete body wraps the provided
  // handler, awaits that exact guarded route, adds static headers, and returns
  // the same response. A matching function name alone never establishes trust.
  const headerFactories = new Set([...source.matchAll(
    /\bfunction\s+(\w+)\(handler:\s*RouteHandler\):\s*RouteHandler\s*\{\s*const\s+(\w+)\s*=\s*apiRoute\(handler\);\s*return\s+async\s*\(request,\s*context\)\s*=>\s*\{\s*const\s+response\s*=\s*await\s+\2\(request,\s*context\);\s*(?:response\.headers\.set\("[^"\n]+",\s*"[^"\n]*"\);\s*)+return\s+response;\s*\};\s*\}/g,
  )].map((match) => match[1]));
  const factoryDecorated = [...source.matchAll(
    /export\s+const\s+(?:GET|POST|PUT|PATCH|DELETE)(?:\s*:\s*RouteHandler)?\s*=\s*(\w+)\(async\s*\(/g,
  )].filter((match) => headerFactories.has(match[1]));
  return directlyWrapped.length + headerDecorated.length + factoryDecorated.length;
}

describe("API route security invariants", () => {
  it("recognizes guarded response decorators but rejects bypasses and replacement responses", () => {
    const guarded = `const collect = apiRoute(async () => ok({}));
      export const GET: RouteHandler = async (request, context) => {
        const response = await collect(request, context);
        response.headers.set("cache-control", "private, no-store");
        return response;
      };`;
    expect(wrappedHandlerCount(guarded)).toBe(1);
    expect(wrappedHandlerCount(guarded.replace("await collect", "await unguarded"))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("return response;", "return ok({});"))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("const response =", "if (request) return ok({}); const response ="))).toBe(0);
  });

  it("recognizes exact guarded header factories but fails closed for bypasses or replacement responses", () => {
    const guarded = `function privateRoute(handler: RouteHandler): RouteHandler {
      const route = apiRoute(handler);
      return async (request, context) => {
        const response = await route(request, context);
        response.headers.set("Cache-Control", "private, no-store");
        return response;
      };
    }
    export const GET = privateRoute(async (request) => ok({}));`;
    expect(wrappedHandlerCount(guarded)).toBe(1);
    expect(wrappedHandlerCount(guarded.replace("apiRoute(handler)", "handler"))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("await route", "await handler"))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("return response;", "return ok({});"))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("const response =", "if (request) return ok({}); const response ="))).toBe(0);
    expect(wrappedHandlerCount(guarded.replace("= privateRoute(async", "= unguarded(async"))).toBe(0);
  });

  it("keeps every route behind the shared API wrapper", async () => {
    const files = await findRouteFiles(API_ROOT);
    expect(files.length).toBeGreaterThanOrEqual(70);

    const unwrapped: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const exportedHandlers = source.match(/export\s+const\s+(?:GET|POST|PUT|PATCH|DELETE)(?:\s*:\s*RouteHandler(?:<[^>]+>)?)?\s*=/g) ?? [];
      if (
        !source.includes('from "@/lib/http/route"')
        || exportedHandlers.length === 0
        || wrappedHandlerCount(source) !== exportedHandlers.length
      ) {
        unwrapped.push(relative(file));
      }
    }

    expect(unwrapped, "Routes bypassing standardized errors, request IDs, and verification gating").toEqual([]);
  });

  it("keeps every mutating route behind the same-origin guard", async () => {
    const files = await findRouteFiles(API_ROOT);
    const unguarded: string[] = [];

    for (const file of files) {
      const source = await readFile(file, "utf8");
      const exposesMutation = /export\s+const\s+(?:POST|PUT|PATCH|DELETE)(?:\s*:\s*RouteHandler(?:<[^>]+>)?)?\s*=/.test(source);
      if (relative(file) === "src/app/api/billing/webhook/route.ts") {
        expect(source).toContain("processPaymentWebhook(");
        expect(source).toContain('request.headers.get("stripe-signature")');
        expect(source).toContain("readRequestBody(request, 1024 * 1024)");
        continue;
      }
      if (exposesMutation && !source.includes("enforceSameOrigin(request)")) {
        unguarded.push(relative(file));
      }
    }

    expect(unguarded, "Mutating routes missing the same-origin request guard").toEqual([]);
  });

  it("applies the opportunity creation throttle to POST rather than catalog reads", async () => {
    const source = await readFile(path.join(API_ROOT, "opportunities", "route.ts"), "utf8");
    const getHandler = source.slice(source.indexOf("export const GET"), source.indexOf("export const POST"));
    const postHandler = source.slice(source.indexOf("export const POST"));
    expect(getHandler).not.toContain('rateLimitKey(request, "opportunity-create"');
    expect(postHandler).toContain('rateLimitKey(request, "opportunity-create"');
  });

  it("keeps private connection feedback throttled by viewer without throttling notification reads", async () => {
    const feedbackSource = await readFile(path.join(API_ROOT, "connections", "[id]", "feedback", "route.ts"), "utf8");
    expect(feedbackSource).toContain('rateLimitKey(request, "connection-feedback", session.userId)');
    expect(feedbackSource).toContain("limit: 30");
    expect(feedbackSource).toContain("windowMs: 60 * 60_000");

    const notificationsSource = await readFile(path.join(API_ROOT, "notifications", "route.ts"), "utf8");
    const getHandler = notificationsSource.slice(notificationsSource.indexOf("export const GET"), notificationsSource.indexOf("export const PATCH"));
    expect(getHandler).not.toContain("enforceRateLimit");
    expect(getHandler).toContain('SELECT n."id", n."type", n."title", n."body", n."actionUrl", n."readAt", n."createdAt"');
    expect(getHandler).toContain("visibleNotificationGuard");
    expect(getHandler).toContain("page.map(projectAnonymousNotification)");
    expect(getHandler).not.toContain('n."metadata"');
    expect(getHandler).not.toContain('n."actorId"');
  });
});
