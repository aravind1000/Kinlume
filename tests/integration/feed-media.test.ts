import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FeedImageDto } from "@/domain/feed-images";
import type { SignalPost } from "@/domain/feed";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

// No external storage or moderation requests. Only synthetic image bytes are used.
const memory = vi.hoisted(() => ({ objects: new Map<string, { data: Uint8Array; contentType: string }>() }));
vi.mock("@/server/providers/storage", async (original) => ({
  ...await original<typeof import("@/server/providers/storage")>(),
  getStorageProvider: () => ({ name: "local", put: async (key: string, file: { data: Uint8Array; contentType: string }) => { memory.objects.set(key, file); },
    read: async (key: string) => memory.objects.get(key) ?? null, remove: async (key: string) => { memory.objects.delete(key); } }),
}));

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = Boolean(databaseUrl && process.env.DATABASE_URL === databaseUrl && process.env.NEXUS_TEST_PROCESS_TREE === "1"
  && new URL(databaseUrl).pathname === "/nexus_test" && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(databaseUrl).hostname));
if (databaseUrl && !guarded) throw new Error("Feed media tests require the exact guarded loopback nexus_test database.");
type Actor = "owner" | "reader";
type Handler = (request: NextRequest, context: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!guarded)("Feed photo API, lifecycle and privacy integration", () => {
  let db: typeof import("@/lib/db/prisma").prisma;
  let uploads: typeof import("@/app/api/feed/images/route");
  let photo: typeof import("@/app/api/feed/images/[id]/route");
  let posts: typeof import("@/app/api/posts/route");
  let post: typeof import("@/app/api/posts/[id]/route");
  let png: Buffer;
  const marker = `feed-image-${randomUUID()}`;
  const users: string[] = [];
  const objectIds: string[] = [];
  const actors = {} as Record<Actor, { id: string; token: string }>;
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? process.env.NEXTAUTH_URL ?? "http://localhost:3000").origin;

  async function invoke(handler: Handler, actor: Actor | null, method: string, path: string, id = "", body?: unknown, requestOrigin = origin) {
    const headers = new Headers({ origin: requestOrigin });
    if (actor) headers.set("cookie", `nexus_session=${actors[actor].token}`);
    const multipart = body instanceof FormData;
    if (!multipart && body !== undefined) headers.set("content-type", "application/json");
    const request = new NextRequest(new URL(path, origin), { method, headers,
      ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }) });
    return handler(request, { params: Promise.resolve({ id }) });
  }
  async function data<T>(response: Response, expected = 200): Promise<T> {
    const envelope = await response.json() as { data: T; error?: unknown };
    expect(response.status, JSON.stringify(envelope.error)).toBe(expected);
    return envelope.data;
  }
  function uploadBody(bytes: Uint8Array = png, type = "image/png") {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "synthetic-architecture.png", { type }));
    return form;
  }
  async function stage(actor: Actor = "owner") {
    const { image } = await data<{ image: FeedImageDto }>(await invoke(uploads.POST, actor, "POST", "/api/feed/images", "", uploadBody()), 201);
    objectIds.push(image.id);
    return image;
  }
  async function publish(imageIds: string[], visibility: "PUBLIC" | "CONNECTIONS_ONLY" | "PRIVATE" = "PUBLIC", actor: Actor = "owner") {
    return (await data<{ post: SignalPost }>(await invoke(posts.POST, actor, "POST", "/api/posts", "", {
      body: `A concrete architecture diagram for my project. ${marker}`, visibility,
      images: imageIds.map((id, index) => ({ id, altText: `Architecture diagram ${index + 1}` })),
    }), 201)).post;
  }
  function get(imageId: string, actor: Actor | null = "reader") { return invoke(photo.GET, actor, "GET", `/api/feed/images/${imageId}`, imageId); }

  beforeAll(async () => {
    if (process.env.MODERATION_PROVIDER && process.env.MODERATION_PROVIDER !== "deterministic") throw new Error("Synthetic feed photo verification requires local deterministic moderation.");
    ({ prisma: db } = await import("@/lib/db/prisma"));
    uploads = await import("@/app/api/feed/images/route"); photo = await import("@/app/api/feed/images/[id]/route");
    posts = await import("@/app/api/posts/route"); post = await import("@/app/api/posts/[id]/route");
    const sessions = await import("@/lib/auth/session");
    const documents = await db.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(documents).toHaveLength(2);
    for (const actor of ["owner", "reader"] as const) {
      const now = new Date();
      const member = await db.user.create({ data: { email: `${marker}-${actor}@example.test`, referralCode: `${marker}-${actor}`, emailVerifiedAt: now,
        onboardingCompleted: true, adultEligibilityConfirmedAt: now,
        profile: { create: { firstName: "Photo", lastName: actor, ageRange: "AGE_25_34" } }, preference: { create: { defaultProfileVisibility: "PUBLIC" } },
        legalAcceptances: { create: documents.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
      } });
      users.push(member.id);
      const token = await sessions.createSessionToken({ userId: member.id, role: "USER", emailVerified: true, onboardingCompleted: true });
      await sessions.persistSession(member.id, token);
      actors[actor] = { id: member.id, token };
    }
    png = await sharp({ create: { width: 32, height: 24, channels: 3, background: "#265e77" } }).png().toBuffer();
  }, 30_000);

  afterAll(async () => {
    if (!db) return;
    await db.post.deleteMany({ where: { authorId: { in: users } } });
    await db.storageObject.deleteMany({ where: { id: { in: objectIds } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    memory.objects.clear();
    await db.$disconnect();
  }, 30_000);

  it("requires authentication and same-origin uploads, and rejects invalid image bodies", async () => {
    expect((await invoke(uploads.POST, null, "POST", "/api/feed/images", "", uploadBody())).status).toBe(401);
    // Request-origin admission rejects foreign hosts before the handler's CSRF check.
    expect((await invoke(uploads.POST, "owner", "POST", "/api/feed/images", "", uploadBody(), "https://untrusted.example")).status).toBe(400);
    expect((await invoke(uploads.POST, "owner", "POST", "/api/feed/images", "", uploadBody(Buffer.from("not a photo")))).status).toBe(400);
    expect((await invoke(uploads.POST, "owner", "POST", "/api/feed/images", "", uploadBody(png, "image/svg+xml"))).status).toBe(415);
  });

  it("stages sanitized WebP privately and abandons only an owner's unattached image", async () => {
    const image = await stage();
    expect(image).toMatchObject({ mimeType: "image/webp", width: 32, height: 24 });
    expect(JSON.stringify(image)).not.toMatch(/objectKey|checksum|provider|ownerId/);
    const inventory = await db.storageObject.findUniqueOrThrow({ where: { id: image.id } });
    expect(inventory).toMatchObject({ purpose: "POST_IMAGE", status: "STAGED", sanitizerVersion: "nexion-sharp-webp-v1", conversationId: null });
    expect((await get(image.id)).status).toBe(404);
    expect((await get(image.id, null)).status).toBe(401);
    const own = await get(image.id, "owner");
    expect(own.status).toBe(200);
    expect(own.headers.get("cache-control")).toContain("no-store");
    expect((await sharp(Buffer.from(await own.arrayBuffer())).metadata()).format).toBe("webp");
    expect((await invoke(photo.DELETE, "reader", "DELETE", image.url, image.id)).status).toBe(404);
    await data(await invoke(photo.DELETE, "owner", "DELETE", image.url, image.id));
    expect((await get(image.id, "owner")).status).toBe(404);
    expect(await db.storageObject.findUniqueOrThrow({ where: { id: image.id } })).toMatchObject({ status: "DELETE_PENDING", expiresAt: null });
  });

  it("atomically publishes, reorders and removes photos with post deletion cleanup", async () => {
    const first = await stage(); const second = await stage();
    const published = await publish([first.id, second.id]);
    expect(published.images.map(({ id }) => id)).toEqual([first.id, second.id]);
    expect((await get(first.id)).status).toBe(200);
    const reordered = await data<{ post: SignalPost }>(await invoke(post.PATCH, "owner", "PATCH", `/api/posts/${published.id}`, published.id,
      { images: [{ id: second.id, altText: "Second diagram first" }, { id: first.id, altText: "First diagram second" }] }));
    expect(reordered.post.images.map(({ id }) => id)).toEqual([second.id, first.id]);
    expect((await get(first.id)).status).toBe(200);
    await data(await invoke(post.PATCH, "owner", "PATCH", `/api/posts/${published.id}`, published.id, { images: [{ id: second.id }] }));
    expect((await get(first.id)).status).toBe(404);
    expect(await db.storageObject.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: "DELETE_PENDING" });
    expect((await invoke(photo.DELETE, "owner", "DELETE", second.url, second.id)).status).toBe(404);
    await data(await invoke(post.DELETE, "owner", "DELETE", `/api/posts/${published.id}`, published.id));
    expect((await get(second.id)).status).toBe(404);
    expect(await db.storageObject.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ status: "DELETE_PENDING" });
  });

  it("revokes image access after privacy changes, disconnection and either-direction blocks", async () => {
    const image = await stage(); const published = await publish([image.id], "PRIVATE");
    expect((await get(image.id)).status).toBe(404);
    expect((await get(image.id, "owner")).status).toBe(200);
    await data(await invoke(post.PATCH, "owner", "PATCH", `/api/posts/${published.id}`, published.id, { visibility: "CONNECTIONS_ONLY" }));
    expect((await get(image.id)).status).toBe(404);
    const [userAId, userBId] = [...users].sort() as [string, string];
    const connection = await db.connection.create({ data: { userAId, userBId, relationshipType: "COLLABORATION" } });
    expect((await get(image.id)).status).toBe(200);
    await db.connection.update({ where: { id: connection.id }, data: { status: "ENDED" } });
    expect((await get(image.id)).status).toBe(404);
    await data(await invoke(post.PATCH, "owner", "PATCH", `/api/posts/${published.id}`, published.id, { visibility: "PUBLIC" }));
    for (const [blockerId, blockedId] of [[actors.owner.id, actors.reader.id], [actors.reader.id, actors.owner.id]]) {
      const block = await db.block.create({ data: { blockerId: blockerId!, blockedId: blockedId! } });
      expect((await get(image.id)).status).toBe(404);
      await db.block.delete({ where: { id: block.id } });
    }
    expect((await get(image.id)).status).toBe(200);
  });

  it("rejects stolen, repeated and expired photos without publishing a partial post", async () => {
    const image = await stage();
    const payload = { body: "A real diagram with useful context", images: [{ id: image.id }] };
    expect((await invoke(posts.POST, "reader", "POST", "/api/posts", "", payload)).status).toBe(404);
    expect((await invoke(posts.POST, "owner", "POST", "/api/posts", "", { ...payload, images: [{ id: image.id }, { id: image.id }] })).status).toBe(422);
    await db.storageObject.update({ where: { id: image.id }, data: { expiresAt: new Date(0) } });
    const count = await db.post.count({ where: { authorId: actors.owner.id } });
    expect((await invoke(posts.POST, "owner", "POST", "/api/posts", "", payload)).status).toBe(404);
    expect(await db.post.count({ where: { authorId: actors.owner.id } })).toBe(count);
    expect((await get(image.id, "owner")).status).toBe(404);
  });

  it("only one concurrent post can claim a staged image", async () => {
    const image = await stage();
    const responses = await Promise.all([1, 2].map((attempt) => invoke(posts.POST, "owner", "POST", "/api/posts", "",
      { body: `A concurrent real diagram ${attempt}`, images: [{ id: image.id }] })));
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 404]);
    expect(await db.postImage.count({ where: { storageObjectId: image.id } })).toBe(1);
  });

  it("database cascades enqueue cleanup and protect referenced image inventory", async () => {
    const image = await stage(); const published = await publish([image.id]);
    await expect(db.storageObject.delete({ where: { id: image.id } })).rejects.toThrow();
    await db.post.delete({ where: { id: published.id } });
    expect(await db.storageObject.findUniqueOrThrow({ where: { id: image.id } })).toMatchObject({ status: "DELETE_PENDING", deleteRequestedAt: expect.any(Date) });
    expect(await db.postImage.count({ where: { storageObjectId: image.id } })).toBe(0);
  });

  it("revokes moderated photos, posts and accounts without leaking removed images in the post DTO", async () => {
    const image = await stage(); const published = await publish([image.id]);
    for (const [subjectType, subjectId] of [["STORAGE_OBJECT", image.id], ["POST", published.id], ["USER", actors.owner.id]] as const) {
      const action = await db.moderationAction.create({ data: { type: "REMOVE_CONTENT", subjectType, subjectId, reason: "Guarded Feed image revocation regression" } });
      try {
        await db.contentRestriction.create({ data: { subjectType, subjectId, removalActionId: action.id } });
        expect((await get(image.id)).status).toBe(404);
        if (subjectType === "STORAGE_OBJECT") {
          const visible = await data<{ post: SignalPost }>(await invoke(post.GET, "reader", "GET", `/api/posts/${published.id}`, published.id));
          expect(visible.post.images).toEqual([]);
        }
      } finally {
        await db.contentRestriction.deleteMany({ where: { removalActionId: action.id } });
        await db.moderationAction.delete({ where: { id: action.id } });
      }
    }
    await db.user.update({ where: { id: actors.owner.id }, data: { status: "SUSPENDED" } });
    try { expect((await get(image.id)).status).toBe(404); }
    finally { await db.user.update({ where: { id: actors.owner.id }, data: { status: "ACTIVE" } }); }
    expect((await get(image.id)).status).toBe(200);
  });
});
