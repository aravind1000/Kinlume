# Connect Kinlume to real services

These are configuration and acceptance steps, not a claim that your accounts have been activated. The application has Gmail SMTP/HTTP email, Gemini/OpenAI-compatible AI, Stripe/Razorpay payments, private S3-compatible storage, HTTP moderation, and telemetry adapters. Each needs its own credentials and verification. A passing build or `CONFIGURATION_VALID` does not prove live delivery or successful payments.

## 1. Protect credentials and check configuration

1. Revoke the Gmail app password previously exposed in configuration using [Google's app-password controls](https://support.google.com/accounts/answer/185833). Removing it from a file does not revoke it. Create a replacement after enabling 2-Step Verification. Do not paste it into chat.
2. From PowerShell, open your **existing** repository-root `.env`; do not overwrite its secrets:

   ```powershell
   Set-Location D:\nexus
   notepad .env
   ```

3. Keep database settings, authentication secrets and `EMAIL_QUEUE_*` encryption keys. Replacing queue keys without retaining retired keys can make pending mail unreadable.
4. Set only the provider fields in the sections below. Never prefix a secret with `NEXT_PUBLIC_`. Production secrets belong in the host's secret manager, not in the repository or Docker image.
5. Run the offline diagnostic:

   ```powershell
   npm run integrations:check
   ```

It reports selected providers, invalid setting **names**, local-only links and next commands without contacting services. `externalServicesVerified:false` and `productionReady:false` are intentional: configuration inspection cannot certify live operation. With `--production`, it validates a copy of the settings against production rules without changing your running environment.

Use only the repository-root `.env` for local file configuration. Shell variables still take precedence, so close old terminals or remove only the stale provider override if changes appear ignored. Do not create additional environment files with competing values. Restart the application **and its workers** after changing settings.

## 2. Gmail SMTP without buying a domain

Use a dedicated account you control. Add these values to `.env`, substituting your mailbox and the **new** app password:

```dotenv
EMAIL_PROVIDER="smtp"
SMTP_HOST="smtp.gmail.com"
SMTP_PORT="587"
SMTP_USER="youraccount@gmail.com"
SMTP_PASSWORD="REPLACE_WITH_NEW_GMAIL_APP_PASSWORD"
EMAIL_FROM="Kinlume <youraccount@gmail.com>"
SMTP_TIMEOUT_MS="8000"
```

`SMTP_USER` and the mailbox in `EMAIL_FROM` must match. Port 587 uses required STARTTLS; 465 uses implicit TLS. Never use your normal Gmail password or disable certificate verification.

1. Verify authentication, without sending a message:

   ```powershell
   npm run email:verify
   ```

   Require `code: VERIFIED`. Configuration errors are not delivery failures; correct the named settings before retrying.
2. Stop the old app using Ctrl+C in its terminal and restart with `npm run dev:local`. Stop any old console/capture email worker; otherwise it may consume mail without sending it externally.
3. Review queued email and sender settings before enabling delivery. With an admin account, `/api/admin/operations/email` exposes safe queue age/count/error information. Do not run this against a database containing messages you do not intend to send.
4. In a separate terminal, keep the delivery process running:

   ```powershell
   Set-Location D:\nexus
   npm run email:work -- --limit=100 --interval-ms=5000
   ```

   This sends eligible queued mail, not just a test email. It runs sequential lease-protected batches, handles backlog, backs off after failures and stops with Ctrl+C. `npm run dev:local` alone still starts only the website. Avoid overlapping old helper loops.
5. Request one **fresh** password-reset email for your own registered account at `/forgot-password`. Check the receiving mailbox and complete the newest link once. Test registration/verification/resend separately. Password recovery intentionally does not reveal whether an account exists.
6. Confirm queue age remains low and no dead letters/repeated retries accumulate. An old expired reset should not be used as the delivery test.

One-shot `npm run email:deliver -- --limit=1` is still available. `sent:1` with `continuationRequired:true` means its batch ended before the queue was proven drained; it does not mean Gmail rejected the send. Watch mode continues automatically.

SMTP acceptance is not proof of inbox placement. For a legitimate message in Spam, choose **Not spam** in the recipient mailbox, inspect Gmail's spam explanation and **Show original** authentication results. Do not share the reset token or full email. These recipient actions do not fix sender reputation for every user. See [Gmail spam guidance](https://support.google.com/mail/answer/1366858).

For a public service, use a verified transactional-email sender/domain and monitor bounces. The existing HTTP adapter uses Resend: `EMAIL_PROVIDER=http`, `EMAIL_API_KEY`, `EMAIL_FROM`. Follow [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction). Keep the same durable worker. Do not claim unlimited free delivery or guaranteed inbox placement.

## 3. Connect Gemini

1. Create a key in [Google AI Studio](https://aistudio.google.com/api-keys) for a project you control. Confirm available models, quota and data terms using [Google's key guide](https://ai.google.dev/gemini-api/docs/api-key) and [pricing](https://ai.google.dev/gemini-api/docs/pricing). Do not enable billing if you are unwilling to pay for quota usage.
2. Configure the server:

   ```dotenv
   AI_PROVIDER="gemini"
   AI_API_KEY="REPLACE_WITH_YOUR_GEMINI_KEY"
   GEMINI_MODEL="gemini-3.5-flash-lite"
   AI_EXTERNAL_PRIVATE_CONTENT="false"
   ```

   Select a currently available structured-output model for your account if the example is unavailable. This repository uses `AI_API_KEY`, not the Google SDK's `GEMINI_API_KEY` variable. `AI_MODEL` and `AI_BASE_URL` belong to the OpenAI-compatible adapter, not Gemini.
3. Run `npm run integrations:check`. Then explicitly opt into one tiny synthetic external request:

   ```powershell
   npm run ai:verify -- --send-test
   ```

   This consumes provider quota and may cost money on a billed account. The one synthetic operation can make up to three bounded transport attempts after transient failures. No application profiles or conversations are sent. Require `verified:true`, `provider:gemini`, `fallbackUsed:false`; a successful local fallback is **not** Gemini verification. The diagnostic distinguishes safe failure codes for access, quota, timeout, blocking and malformed output.
4. Restart the website. Test `/agent` with a non-sensitive query such as “Find people with design skills.” Results must reference actual authorized people and links. With the default privacy setting, application AI tasks (Agent, onboarding, introductions, Compiler and summaries) still use local fallback: only the explicitly synthetic probe opts out. A successful probe therefore proves provider connectivity, **not** that your Agent sends user data to Gemini.
5. Keep `AI_EXTERNAL_PRIVATE_CONTENT=false` for free-tier experiments. To use Gemini for real application tasks, first review the provider contract, privacy notice, lawful authorization and appropriate user consent; then deliberately set `AI_EXTERNAL_PRIVATE_CONTENT=true` and restart. This authorizes transfer of the bounded task input, including relevant user queries/context, to the provider; it does not override record permissions. Review [Gemini data terms](https://ai.google.dev/gemini-api/terms) before any opt-in. Use consented staging accounts, check AI usage/audit entries report GEMINI without fallback, and inspect summary evidence. Never test with another person's private data to prove connectivity.

Structured responses are validated; retries share a total deadline. The provider cannot bypass application authorization or invent database identities. Summary evidence is checked against the supplied authorized sources.

## 4. Connect payments and enable paid plans

Business is enabled as a **single-account** paid tier with higher limits. It does not include organization seats, shared billing or workspace administration. Free remains usable when paid-provider configuration is unavailable. Pro, Elite and Business require distinct positive monthly gateway prices/plans.

Choose **one** supported provider and follow [the complete billing guide](billing.md): it includes both Stripe and Razorpay configuration, webhook events, hosted checkout, cancellation, reconciliation and failure handling. Do not switch providers underneath active subscriptions or mix test keys with live prices.

### Razorpay test setup

1. Create/activate a merchant account as required by the provider and enable Subscriptions. Start in **Test mode**. Generate a test key ID and secret.
2. Create three fixed monthly plans in the same account/mode. Copy each `plan_...` ID; the website fetches prices from the gateway rather than inventing retail prices.
3. Configure:

   ```dotenv
   PAYMENT_PROVIDER="razorpay"
   PAYMENT_KEY_ID="rzp_test_REPLACE_ME"
   PAYMENT_SECRET="REPLACE_WITH_TEST_SECRET"
   PAYMENT_WEBHOOK_SECRET="REPLACE_WITH_SEPARATE_WEBHOOK_SECRET"
   PAYMENT_PRICE_PRO="plan_REPLACE_PRO"
   PAYMENT_PRICE_ELITE="plan_REPLACE_ELITE"
   PAYMENT_PRICE_BUSINESS="plan_REPLACE_BUSINESS"
   PAYMENT_SUBSCRIPTION_CYCLES="120"
   ```

4. Register a test webhook at your **reachable HTTPS** `/api/billing/webhook` endpoint. For local testing use a controlled HTTPS forwarding endpoint; a remote gateway cannot reach `localhost`. Follow [Razorpay webhook testing](https://razorpay.com/docs/webhooks/validate-test/). Enable the subscription/payment lifecycle events listed in `billing.md`. Retain the webhook signing secret server-side.
5. Run `npm run payment:verify`. It reads all three prices only: no customer, subscription or charge is created. `VERIFIED` is not proof of webhook delivery or checkout.
6. Follow the acceptance flow below. Reference [Razorpay subscription integration](https://razorpay.com/docs/payments/subscriptions/integration-guide/) for account restrictions and current test-payment details. This application uses hosted subscription links and verified server-side state, not a client-only payment-success flag.

### Stripe alternative

Use an approved Stripe account in sandbox mode. Configure `PAYMENT_PROVIDER=stripe-compatible`, a test `PAYMENT_SECRET`, three recurring monthly `price_...` IDs and the webhook secret. Configure the customer portal for supported plans, payment methods, invoices and cancellation. The CLI can forward local test webhooks:

```powershell
stripe listen --forward-to http://localhost:3000/api/billing/webhook
```

Use the signing secret from that listener for local tests; it differs from a dashboard endpoint secret. See [Stripe subscription events](https://docs.stripe.com/billing/subscriptions/webhooks). Set up the exact events in `billing.md`, then run `npm run payment:verify`.

### Required payment acceptance flow

1. Verify your keys and prices are test-mode. Restart the app; sign in as an ordinary test member and open `/billing?tab=compare`.
2. Choose each paid tier using separate test accounts and complete the provider's hosted **sandbox** checkout. Confirm the displayed amount/currency and the Business single-account disclosure.
3. Confirm a signed webhook was accepted. A success URL must never itself grant access.
4. First inspect reconciliation without applying changes:

   ```powershell
   npm run billing:reconcile -- --dry-run
   ```

5. After reviewing the target account, mode and stored gateway state, opt into synchronization:

   ```powershell
   npm run billing:work -- --apply
   ```

   This continuously updates local entitlements from authenticated provider records. It does not fabricate paid status. It is deliberately **not started automatically** by `dev:local` or enabled by default in Compose. Stop with Ctrl+C. Run under an owned supervisor in staging/production after approval.
6. Verify paid limits after confirmed payment, repeated checkout clicks, duplicate webhook delivery, delayed/out-of-order events, declined payment, renewal and cancellation at period end. A failed/pending payment must not unlock paid access; expired access returns to Free.
7. Complete bank/KYC activation, publish your policies, configure live products/keys/webhook in the same account and repeat an approved low-value transaction/refund process before accepting public customers. Never use real card details in automated tests.

Local mock mode and provider sandbox tests do not collect revenue. Real transactions can incur fees and taxes; free setup is not free processing. Review [Razorpay pricing](https://razorpay.com/pricing/) or your Stripe agreement rather than relying on a fixed fee quoted in this guide.

## 5. Public links and remaining service configuration

For public users, replace both origins with the **same stable HTTPS address**:

```dotenv
NEXTAUTH_URL="https://YOUR_PUBLIC_HOST"
NEXT_PUBLIC_APP_URL="https://YOUR_PUBLIC_HOST"
```

A hosting-provided subdomain may be sufficient; localhost reset links work only on the computer hosting the app. Do not expose a development server or open database ports as your public deployment. Rebuild when changing `NEXT_PUBLIC_*` configuration.

| Service | Configuration and acceptance |
| --- | --- |
| PostgreSQL | Set `DATABASE_URL` privately; run `npm run db:deploy` once per release. Back up and prove restoration. Never run demo seeds on production. |
| Private uploads | Set `STORAGE_PROVIDER=s3`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`. Use a private bucket and least-privilege credentials. Test allowed upload/read/delete plus denial to another account. Existing local objects need an explicit migration before switching. |
| Moderation | Set `MODERATION_PROVIDER=http`, HTTPS `MODERATION_API_URL`, `MODERATION_API_KEY`, `MODERATION_MODEL`. The endpoint must implement the repository's strict text/image moderation contract; it is not an arbitrary vendor URL. See `src/server/providers/moderation.ts` and `tests/unit/moderation-provider.test.ts` for request/response examples. Test allow/flag/hold, provider outage, appeals and human review. |
| Rate limits | Set `RATE_LIMIT_PROVIDER=database` for shared enforcement. Do not use in-memory rate limits across public instances. |
| Logs/metrics | Configure `OBSERVABILITY_PROVIDER=otlp` and HTTPS collector settings in `.env` when using a remote collector; validated setting names are defined in `src/lib/config/env.ts`. Ensure alerts reach an operator; never log tokens or message bodies. |
| Registration | Public production requires `REGISTRATION_MODE=invitation-only` (or closed maintenance), dedicated HMAC secrets and current legal documents. Do not bypass the launch gate to make a health check green. |

Run `npm run integrations:check -- --production`; fix listed fields instead of enabling `ALLOW_INSECURE_PRODUCTION_PROVIDERS`. Configure the reverse proxy exactly as described in [operations.md](operations.md), then verify `/api/health/live` and `/api/health/ready`. Neither endpoint certifies third-party provider availability.

## 6. Keep workers running and test the release

Email and billing are separate processes so web requests do not wait on external services. For local use keep the respective terminal open; for deployment use your host's service supervisor and alerts for stale worker heartbeats, queue age and billing failures.

The Compose `operations` profile is opt-in. `email-worker` now continuously drains eligible mail and restarts if its process fails. `billing-worker` remains a one-shot `--dry-run` by default: configure an explicitly approved `billing:work -- --apply` service/scheduler before live launch. Do not accidentally start console email against real pending mail.

Run tests only against the disposable local `/nexus_test` database:

```powershell
npm run lint
npm run typecheck
node scripts/test-environment.mjs validate
node scripts/test-environment.mjs deploy
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs test
node scripts/test-environment.mjs build
node scripts/test-environment.mjs journeys
node scripts/test-environment.mjs seed
```

The guarded commands deliberately use captured email/mock AI/mock payment and do not prove live integrations. Complete the real mailbox, synthetic Gemini and sandbox payment checks above separately. You must own and configure the provider accounts; application code cannot supply merchant approval, revoke Gmail credentials, guarantee spam placement or make paid services unlimited/free.
