# Billing setup and verification

Visitors can compare plans on the public marketing page. `GET /api/plans` returns only plan code, name, feature limits, provider price, availability, launch status, and the configured provider name; it contains no member or subscription data. A provider price failure leaves Free and other plans visible while marking only the affected paid plan unavailable. Members can open `/billing` directly or use **Settings → Plan → Plans & billing**. The page shows plan comparisons, provider prices when available, usage including referral bonuses, payment status, cancellation, and the customer portal. The `0004_plan_catalog` migration installs all four plans on a fresh database without demo data and preserves any existing plan records.

Free is always available. Pro, Elite and **Business** can be selected when the configured provider confirms availability. Business checkout is enabled in the catalog, authenticated billing page and server validation. It grants one account the Business feature allowances; it does not provision organization seats or a multi-user company workspace. The mock provider displays its plans as demos without claiming a retail price or charging money.

Test-mode development does not require a real payment. Live processing is not completely free: gateway fees, taxes, account eligibility and merchant activation/KYC are controlled by the provider. Choose one gateway and complete its test-mode journey before activating live billing. Keep credentials server-side in the git-ignored `.env` or deployment secrets, never in committed files or `NEXT_PUBLIC_*` values.

## Stripe configuration

Set these server-only environment values on the application deployment:

```dotenv
PAYMENT_PROVIDER=stripe-compatible
PAYMENT_SECRET=sk_test_REPLACE_WITH_YOUR_STRIPE_SECRET
PAYMENT_WEBHOOK_SECRET=whsec_REPLACE_WITH_ENDPOINT_SECRET
PAYMENT_PRICE_PRO=price_REPLACE_WITH_PRO_MONTHLY_PRICE
PAYMENT_PRICE_ELITE=price_REPLACE_WITH_ELITE_MONTHLY_PRICE
PAYMENT_PRICE_BUSINESS=price_REPLACE_WITH_BUSINESS_MONTHLY_PRICE
NEXT_PUBLIC_APP_URL=https://your-company-domain.example
NEXTAUTH_URL=https://your-company-domain.example
```

Create your own Stripe products and prices in the correct account and mode. Each configured price must be active, have a fixed amount, and recur once per month. Choose your company’s amounts, currency, tax setup, refund policy, and customer support details before enabling live checkout. The application retrieves the actual price and currency from Stripe, so there are no hard-coded retail prices. Test keys require test prices and the test endpoint secret; live keys require live prices and the live endpoint secret. The adapter pins Stripe API version `2024-06-20` and supports both subscription-level and subscription-item billing-period responses.

All three paid prices must be distinct, active, fixed and positive. The adapter verifies each fetched price ID against the configured mapping. Start with test keys and test prices; change all credentials, prices and webhook secrets together only after the merchant account is activated and staging has passed. Checkout and portal redirects are restricted to their exact secure Stripe-hosted origins; custom checkout domains are not supported by this integration.

Enable the Stripe customer portal in the same account and mode. Configure invoices, payment method updates, cancellation, and only the mapped Pro, Elite and Business prices as plan-change destinations. Keep quantity 1: billing is per account, not per organization seat. Existing subscribers change plans through the portal, which presents Stripe’s billing and proration details. Kinlume deliberately creates no second subscription for an active, trialing, incomplete, or overdue account. See [Stripe customer portal sessions](https://docs.stripe.com/api/customer_portal/sessions/create).

Register an HTTPS webhook at `/api/billing/webhook`. Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, and `invoice.updated`. Copy this endpoint’s signing secret to `PAYMENT_WEBHOOK_SECRET`. CLI forwarding uses its own signing secret. See [Stripe webhook setup](https://docs.stripe.com/webhooks) and [Checkout sessions](https://docs.stripe.com/api/checkout/sessions/create).

## State and failure behavior

Checkout success URLs never grant paid access. Stripe webhooks verify the raw-body HMAC with a five-minute timestamp tolerance, reject forged payloads, and persist a durable event receipt before responding. The required billing worker then fetches current provider state outside the database transaction and applies it through ownership, revision and lease guards. A browser session cookie cannot interfere with this HMAC-authenticated endpoint. Active Stripe subscriptions also require a paid latest invoice; explicit trials can grant access without one. This invoice check covers delayed payment methods, where Stripe can keep a subscription active after payment fails. Past-due, unpaid, paused, incomplete and pending-payment subscriptions use Free allowances while remaining manageable in billing. Cancelled and expired subscriptions also use Free allowances. See [Stripe subscription payment states](https://docs.stripe.com/billing/subscriptions/overview).

Keep configured price IDs stable while subscriptions use them. Retire or migrate existing subscriptions before replacing a mapped price ID; unknown prices fail closed and require operator reconciliation. Do not switch gateways while another gateway still has unresolved active or pending subscriptions.

An open checkout is persisted and reused across repeated clicks. Changing to another plan is blocked while the existing checkout is open or needs reconciliation. Account deletion cannot bypass unresolved real subscriptions or payments. Provider timeouts return sanitized errors. Stripe retry uses the same durable idempotency key; an already-completed checkout can be recovered even when its hosted URL is null. Monitor non-2xx webhook deliveries and use the provider’s resend facility to recover missed events.

Cancelling renewal keeps access until the paid-through date. Metered features require a stored active/trialing Stripe subscription whose current period has not expired, even if a webhook is delayed; there is no implicit grace period. A delayed successful-renewal webhook can temporarily return an account to Free limits until the event or reconciliation updates the period. Explicit non-billing plan grants and development/demo plans keep their existing behavior. The demo provider is explicitly labelled on the page, charges no money, and is intended only for development and isolated tests.

## Scheduled recovery for missed webhooks

Run a dedicated, supervised worker with the same database and payment environment. Webhook capture deliberately does not activate a subscription inside the HTTP request, so **the worker is required**, not merely optional recovery. Start continuous apply-mode processing with:

```powershell
npm run billing:work -- --apply --interval-ms=5000 --limit=100
```

Alternatively schedule bounded one-shot runs. Both inspection and apply commands require an explicit mode:

```powershell
npm run billing:reconcile -- --dry-run --limit=100
npm run billing:reconcile -- --apply --limit=100
```

The limit is a shared batch budget across webhook receipts, checkouts and subscriptions, not a separate allowance per type. Increase `--limit` up to 1000 to match volume and monitor `continuationRequired`. Dry-run inspects due work and writes worker lease/health metadata but does not fetch or apply provider subscriptions. `--full` also considers subscriptions outside the normal due schedule. Completed checkouts can recover subscriptions after missed webhooks. Expired checkout records leave the pending queue while retaining retry metadata.

The command emits JSON summaries with checked/applied/retried/quarantined counts and sanitized error codes. A failed record does not stop the remaining batch. Retries use bounded backoff; permanent failures and exhausted attempts are quarantined for review. Watch mode starts another batch only after the previous one finishes, with PostgreSQL leases preventing overlapping claims, and stops on Ctrl+C/SIGTERM. Your deployment must supervise/restart it. The admin `/api/admin/operations/billing` endpoint tracks both Stripe and Razorpay backlog and requires recent successful **apply-mode** work; passing dry-runs alone cannot report healthy processing. No live payment account was exercised by local tests.

Docker deployments include an opt-in `billing-worker` service in the `operations` profile. It uses the builder image containing TypeScript source and worker dependencies; the compact web runner intentionally has neither. After the application and migrations are ready, explicitly override its command for inspection:

```powershell
docker compose --profile operations run --rm --no-deps billing-worker npm run billing:reconcile -- --dry-run --limit=100
```

Configure your scheduler to run this explicit mutation command every five minutes, capture its output, alert on failure, and prevent overlapping runs:

```powershell
docker compose --profile operations run --rm --no-deps billing-worker npm run billing:reconcile -- --apply --limit=100
```

The worker inherits the application’s server environment and runs as a non-root user with a read-only filesystem and temporary scratch space. The operations profile never starts during ordinary `docker compose up`. Its default command is a one-shot dry run. Configure a supervised `npm run billing:work -- --apply` override only after approving the provider mode and target database; it is not enabled automatically.

## Razorpay setup

1. Create/activate a Razorpay merchant account and confirm Subscriptions is enabled. Start in test mode.
2. Create distinct Pro, Elite and Business plans with monthly interval 1 and a positive fixed amount. Record the `plan_...` IDs, not payment-link IDs.
3. Configure the same server-only values for the app and worker:

   ```dotenv
   PAYMENT_PROVIDER=razorpay
   PAYMENT_KEY_ID=rzp_test_REPLACE_ME
   PAYMENT_SECRET=REPLACE_WITH_TEST_KEY_SECRET
   PAYMENT_WEBHOOK_SECRET=REPLACE_WITH_STRONG_WEBHOOK_SECRET
   PAYMENT_PRICE_PRO=plan_REPLACE_PRO
   PAYMENT_PRICE_ELITE=plan_REPLACE_ELITE
   PAYMENT_PRICE_BUSINESS=plan_REPLACE_BUSINESS
   PAYMENT_SUBSCRIPTION_CYCLES=120
   ```

4. Configure a public HTTPS staging/tunnel endpoint at `/api/billing/webhook` with the same secret. Enable subscription lifecycle events including `subscription.authenticated`, `subscription.activated`, `subscription.charged`, `subscription.pending`, `subscription.halted`, `subscription.paused`, `subscription.resumed`, `subscription.cancelled`, `subscription.completed`, and `invoice.paid` when available for the account.
5. Restart the app and worker. Checkout redirects to a validated Razorpay-hosted subscription link. After a test payment, return to `/billing` and refresh after the worker applies the confirmed subscription.

Razorpay has no customer portal in this implementation. Members cancel renewal in Kinlume; switching plans requires the current subscription to end before a new checkout. Automatic proration/refunds are not implemented. Access requires a paid invoice matching the exact subscription, customer, current period, amount and currency. Confirmed cancellation preserves the paid period.

Razorpay creation does not promise an idempotency key. An ambiguous subscription-create timeout is fenced and is **never automatically retried**. An operator must inspect the provider dashboard and quarantined attempt before allowing another payment. Do not delete pending records merely to bypass the warning. HMAC validation uses the raw body, while replay deduplication uses its signed digest rather than the unsigned event-ID header. See [Razorpay Subscriptions](https://razorpay.com/docs/payments/subscriptions/) and [webhooks](https://razorpay.com/docs/webhooks/).

## Read-only provider verification

```powershell
npm run payment:verify
```

This fetches only the three configured prices and reports test/live credential mode without exposing secrets. It creates no customer, checkout, subscription, invoice or charge. Success proves provider authentication and price configuration, not webhook delivery or completed live checkout.

## Release validation

Local automated coverage checks forged, expired, rotated, and replayed signatures; configured prices and currencies; API failures; idempotent checkout; subscription ownership; duplicate and late events; pending-payment safeguards; cancellation; and restart-safe demo cancellation. Run:

```powershell
npm test -- --run tests/unit/plan-catalog.test.ts tests/unit/payment-provider.test.ts tests/unit/billing-service.test.ts tests/unit/billing-ui.test.tsx tests/unit/billing-entitlements.test.ts tests/security/api-route-guards.test.ts
```

Before accepting real customers, run a complete provider **test-mode** journey on HTTPS staging for Pro and Business: subscribe from Free; verify the signed receipt and worker grant the billed plan; exercise failed payment and recovery; cancel renewal; verify access through the paid period and Free afterward; resend an event and deliver older events to confirm they cannot regress state. In Stripe also view invoices, change the payment method and switch mapped plans in the portal. Repeat a checkout click and try account deletion while payment is pending. Confirm mobile layout and keyboard access on `/billing`.

Real merchant activation/KYC, account configuration, network integration, portal policy, taxes, receipts and test-mode checkout must be validated with the owner’s credentials before launch. Only then configure live keys, live prices, HTTPS canonical URLs and the live endpoint signing secret together. No real purchase, payment or merchant-account change is performed by the local test suite.
