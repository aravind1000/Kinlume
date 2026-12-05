import { apiRoute } from "@/lib/http/route";
import { ok } from "@/lib/http/responses";
import { readRequestBody } from "@/lib/security/request";
import { processPaymentWebhook } from "@/server/services/billing-service";
import { getEnv } from "@/lib/config/env";

export const runtime = "nodejs";

// The payment provider authenticates this endpoint with its raw-body HMAC.
// Browser cookies and Origin headers are not its authentication mechanism.
export const POST = apiRoute(async (request) => {
  const bytes = await readRequestBody(request, 1024 * 1024);
  const signature = getEnv().PAYMENT_PROVIDER === "razorpay" ? request.headers.get("x-razorpay-signature") : request.headers.get("stripe-signature");
  return ok(await processPaymentWebhook(new TextDecoder().decode(bytes), signature));
});
