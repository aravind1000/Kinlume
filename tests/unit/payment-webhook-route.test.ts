import { createHmac } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { resetEnvForTests } from "@/lib/config/env";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  db: { paymentWebhookReceipt: { create: vi.fn(), findUnique: vi.fn() }, $queryRaw: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/lib/auth/session", () => ({ getSession: mocks.session }));
vi.mock("@/lib/logging/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { POST } from "@/app/api/billing/webhook/route";

const timestamp = 1_800_000_000;
const secret = "test-only-webhook-secret";
const context = { params: Promise.resolve({}) };
const stripePayload = JSON.stringify({ id: "evt_business", created: timestamp, type: "customer.subscription.updated", data: { object: { id: "sub_business" } } });
const razorpayPayload = JSON.stringify({ entity: "event", created_at: timestamp, event: "subscription.charged", payload: { subscription: { entity: { id: "sub_business" } } } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(timestamp * 1000);
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PAYMENT_PROVIDER", "stripe-compatible");
  vi.stubEnv("PAYMENT_SECRET", "sk_test_unit_test_key");
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", secret);
  vi.stubEnv("PAYMENT_PRICE_PRO", "price_pro");
  vi.stubEnv("PAYMENT_PRICE_ELITE", "price_elite");
  vi.stubEnv("PAYMENT_PRICE_BUSINESS", "price_business");
  resetEnvForTests();
  mocks.session.mockRejectedValue(new Error("Browser session must not be read for a payment webhook"));
  mocks.db.paymentWebhookReceipt.create.mockResolvedValue({ id: "receipt" });
  mocks.db.$queryRaw.mockResolvedValue([{ now: new Date(timestamp * 1000) }]);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Webhook capture must not call a payment API")));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

function stripeSignature(payload: string, time = timestamp) {
  return `t=${time},v1=${createHmac("sha256", secret).update(`${time}.${payload}`).digest("hex")}`;
}
function request(body: string, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost:3000/api/billing/webhook", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
}

it("accepts raw signed Stripe bytes with no browser session and queues enrichment", async () => {
  const body = `\n ${stripePayload} \n`;
  const response = await POST(request(body, { "stripe-signature": stripeSignature(body), cookie: "nexus-session=unrelated-invalid-cookie" }), context);
  expect(response.status).toBe(200);
  expect(mocks.session).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.db.paymentWebhookReceipt.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ provider: "stripe-compatible", providerEventId: "evt_business", subscriptionExternalId: "sub_business", status: "PENDING" }) }));
});

it("durably deduplicates a signed Stripe retry with a new delivery timestamp", async () => {
  await POST(request(stripePayload, { "stripe-signature": stripeSignature(stripePayload) }), context);
  const captured = mocks.db.paymentWebhookReceipt.create.mock.calls[0]![0].data;
  mocks.db.paymentWebhookReceipt.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "6.19.3" }));
  mocks.db.paymentWebhookReceipt.findUnique.mockResolvedValue(captured);
  const response = await POST(request(stripePayload, { "stripe-signature": stripeSignature(stripePayload, timestamp + 10) }), context);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { received: true, duplicate: true } });
});

it.each([undefined, "t=bad,v1=bad", `t=${timestamp},v1=${"0".repeat(64)}`])("rejects missing or forged Stripe signatures before any database write: %s", async (signature) => {
  const response = await POST(request(stripePayload, signature ? { "stripe-signature": signature } : {}), context);
  expect(response.status).toBe(400);
  expect(mocks.db.paymentWebhookReceipt.create).not.toHaveBeenCalled();
});

it("rejects altered signed bytes and oversized bodies without storing receipts", async () => {
  expect((await POST(request(`${stripePayload} `, { "stripe-signature": stripeSignature(stripePayload) }), context)).status).toBe(400);
  expect((await POST(request("x".repeat(1024 * 1024 + 1)), context)).status).toBe(413);
  expect(mocks.db.paymentWebhookReceipt.create).not.toHaveBeenCalled();
});

it("uses only Razorpay's signature header when Razorpay is configured", async () => {
  vi.stubEnv("PAYMENT_PROVIDER", "razorpay");
  vi.stubEnv("PAYMENT_KEY_ID", "rzp_test_unitkey");
  vi.stubEnv("PAYMENT_PRICE_PRO", "plan_pro");
  vi.stubEnv("PAYMENT_PRICE_ELITE", "plan_elite");
  vi.stubEnv("PAYMENT_PRICE_BUSINESS", "plan_business");
  resetEnvForTests();
  const signature = createHmac("sha256", secret).update(razorpayPayload).digest("hex");
  expect((await POST(request(razorpayPayload, { "stripe-signature": signature }), context)).status).toBe(400);
  expect(mocks.db.paymentWebhookReceipt.create).not.toHaveBeenCalled();
  const response = await POST(request(razorpayPayload, { "x-razorpay-signature": signature, "x-razorpay-event-id": "untrusted-header" }), context);
  expect(response.status).toBe(200);
  expect(mocks.db.paymentWebhookReceipt.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ provider: "razorpay", providerEventId: expect.stringMatching(/^razorpay-[a-f0-9]{64}$/), subscriptionExternalId: "sub_business", status: "PENDING" }) }));
  expect(mocks.session).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
