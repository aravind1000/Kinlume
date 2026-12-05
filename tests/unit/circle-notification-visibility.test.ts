import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RouteHandler } from "@/lib/http/route";

const mocks = vi.hoisted(() => ({ query: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $queryRaw: mocks.query } }));
vi.mock("@/lib/auth/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/http/route", () => ({ apiRoute: (handler: RouteHandler) => handler }));

import { GET, PATCH } from "@/app/api/notifications/route";
import { circleDiscussionNotificationGuard } from "@/server/services/circle-notification-visibility";

const context = { params: Promise.resolve({}) };

describe("Circle discussion notification visibility", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ userId: "viewer" });
  });

  it("applies current discussion access before listing and counting unread notifications", async () => {
    const notification = { id: "visible-notice", type: "CIRCLE_ACTIVITY", title: "New Circle reply", body: "Someone replied.", actionUrl: "/circles/circle?post=post", readAt: null, createdAt: new Date("2026-09-30T10:00:00Z") };
    mocks.query.mockResolvedValueOnce([notification]).mockResolvedValueOnce([{ count: 1 }]);
    const response = await GET(new NextRequest("http://localhost:3000/api/notifications?limit=5"), context);
    expect(await response.json()).toMatchObject({ data: { notifications: [{ id: "visible-notice" }], unreadCount: 1 } });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    for (const [query] of mocks.query.mock.calls as [Prisma.Sql][]) {
      expect(query.sql).toContain(circleDiscussionNotificationGuard.sql);
      expect(query.sql).toContain('n."type" <> \'MESSAGE\'::"NotificationType"');
      expect(query.values).toContain("viewer");
      expect(query.sql).toContain('membership."status" = \'ACTIVE\'');
    }
    const list = mocks.query.mock.calls[0]![0] as Prisma.Sql;
    expect(list.sql.indexOf('FROM "CirclePost"')).toBeLessThan(list.sql.lastIndexOf("LIMIT"));
    expect(list.values).toContain(6); // One extra visible row determines pagination.
  });

  it("uses the same source visibility when marking notifications read", async () => {
    mocks.query.mockResolvedValueOnce([]);
    const response = await PATCH(new NextRequest("http://localhost:3000/api/notifications", { method: "PATCH", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify({ ids: ["hidden-private-reply"] }) }), context);
    expect(await response.json()).toEqual({ data: { updated: 0 } });
    const query = mocks.query.mock.calls[0]![0] as Prisma.Sql;
    expect(query.sql).toContain(circleDiscussionNotificationGuard.sql);
    expect(query.sql).toContain('n."type" <> \'MESSAGE\'::"NotificationType"');
    expect(query.values).toContain("hidden-private-reply");
    expect(query.sql).not.toContain("hidden-private-reply");
  });

  it("checks source, parent, author and Circle eligibility even after outbox expiry", () => {
    const { sql, values } = circleDiscussionNotificationGuard;
    expect(sql).toContain('e."id" IS NULL');
    expect(sql).toContain('comment."postId" = post."id"');
    expect(sql).toContain('parent."id" = comment."parentId" AND parent."postId" = post."id"');
    expect(sql).toContain('post."id" = n."metadata"->>\'postId\'');
    expect(sql).toContain('comment."authorId" = n."actorId"');
    expect(sql).toContain('blocked."blockerId" = n."userId"');
    expect(sql).toContain('blocked."blockedId" = n."userId"');
    expect(sql).toContain('report."reporterId" = n."userId"');
    expect(sql.match(/actor\."emailVerifiedAt" IS NOT NULL/g)).toHaveLength(4);
    expect(values).toEqual(["CIRCLE", "CIRCLE_POST", "USER", "USER", "CIRCLE_COMMENT", "USER", "CIRCLE_COMMENT", "USER"]);
  });
});
