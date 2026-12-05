# Production operations

This runbook defines the release contract for Kinlume. Passing CI means the repository builds and its automated contracts pass against disposable infrastructure. It does not, by itself, prove that a deployment is safe to expose to users.

## Launch decision

Do not accept real users or money until every item in this section is resolved and verified in the target environment:

- The `stripe-compatible` adapter implements hosted Checkout, signed and idempotent webhooks, subscription reconciliation and a customer portal. Configure monthly Stripe prices, the webhook endpoint, and portal settings; exercise test-mode purchases, payment failure, duplicate/late webhook delivery, plan changes and cancellation before switching to live credentials. The `mock` adapter is local simulation and collects no money. Refunds/disputes and business billing policies are handled by the operator in Stripe.
- The `s3` adapter implements private object upload/read/delete with AWS Signature V4. Verify it against your bucket and credentials, lifecycle/backups and deployment region before launch. Objects are served only through the authorized upload API with private/no-store caching. `local` storage remains for development; never expose the upload directory as static files. Existing local objects require a controlled migration before switching storage backends.
- Email uses a Resend-compatible HTTP transport and the configured `EMAIL_FROM` identity. Before launch, verify that sender/domain with the provider and configure delivery/bounce handling and provider monitoring. `EMAIL_PROVIDER=console` does not deliver verification or password-reset mail.
- Set `RATE_LIMIT_PROVIDER=database` for shared atomic throttles across instances and apply `0003_shared_rate_limits`. Messaging refreshes every five seconds while visible and on focus using authorized database reads. The in-process realtime provider is a development event hook, not a WebSocket service. Native push, typing presence and guaranteed background delivery are not implemented.
- Password-authenticated account export, password change/session revocation and account deletion are available in Settings. Deletion removes owned communities and their group conversations, archives remaining direct chats and removes the member's authored data and uploads. Security/moderation audit records, other members' retained content, backups and payment-provider records require an explicit retention policy. The shipped Privacy and Terms pages need organization-specific business contacts and counsel review before launch.
- Structured JSON logs are available, but a production log sink, alert rules, uptime checks, metrics/tracing, incident ownership, and paging have to be connected by the operator.

AI can run through the OpenAI-compatible adapter when its key, base URL, and model are configured. The mock provider is deterministic development behavior, not an external AI service.

Automated moderation currently consists of three deterministic sensitive-text rules, not comprehensive abuse/fraud detection or a calibrated safety model. Member reports and admin actions require an assigned human moderation team, escalation procedures and response targets. Review the community's risk and integrate a dedicated moderation service if required before public registration.

## Runtime contract

The application fails startup validation when production has no database URL, uses an example authentication secret, exposes a non-loopback HTTP origin, or configures an external provider without its required credentials. Empty optional values are treated as unset so a selected provider cannot silently fall back.

Production also rejects `AI_PROVIDER=mock`, `EMAIL_PROVIDER=console`, the test-only `EMAIL_PROVIDER=capture`, `PAYMENT_PROVIDER=mock`, `STORAGE_PROVIDER=local`, and `RATE_LIMIT_PROVIDER=memory`. `ALLOW_INSECURE_PRODUCTION_PROVIDERS=true` is an explicit escape hatch only for a production-mode process used in local/single-host evaluation. It produces a startup warning and must never be enabled for a public deployment.

Required production values:

| Setting | Contract |
| --- | --- |
| `DATABASE_URL` | PostgreSQL URL for the application database; use least-privilege credentials and a private network |
| `AUTH_SECRET` | Generate at least 32 random bytes (43+ base64url characters) and store it in the platform secret manager |
| `NEXTAUTH_URL` | Canonical HTTPS origin, with no path/query/fragment |
| `NEXT_PUBLIC_APP_URL` | Same canonical origin as `NEXTAUTH_URL` |
| `TRUST_PROXY_MODE` | `none` for a directly reached process; `single` only behind one edge that overwrites the exact forwarded fields below |
| `LOG_LEVEL` | `info` is the normal production default |

Provider selections are atomic contracts:

| Selection | Additional required values | Current launch status |
| --- | --- | --- |
| `AI_PROVIDER=openai-compatible` | `AI_API_KEY`; configure `AI_BASE_URL` and `AI_MODEL` | Implemented; verify quotas, data policy, latency, and fallback behavior |
| `EMAIL_PROVIDER=http` | `EMAIL_API_KEY`, `EMAIL_FROM` | Transport implemented; sender/domain verification and delivery operations remain deployment work |
| `PAYMENT_PROVIDER=stripe-compatible` | `PAYMENT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `PAYMENT_PRICE_PRO`, `PAYMENT_PRICE_ELITE`, `PAYMENT_PRICE_BUSINESS` | Implemented; verify Stripe test mode and signed webhook delivery before live activation |
| `STORAGE_PROVIDER=s3` | `STORAGE_ENDPOINT`, `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `STORAGE_BUCKET`, `STORAGE_REGION` (us-east-1 default; auto for R2) | Implemented; verify private upload/read/delete with your bucket |

`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` and `DEPLOYMENT_VERSION` are build-time settings. For multiple instances, deploy the exact same immutable image to every instance. Use a base64 AES key of 16, 24, or 32 bytes when builds must share Server Function encryption, and give each release a stable deployment version to protect clients during rolling updates. Never print the encryption key in build logs or store it in an image build argument.

## Release procedure

Stripe setup: create active recurring monthly prices, supply their IDs in `PAYMENT_PRICE_*`, and register `/api/billing/webhook` for `checkout.session.completed` and `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Store that endpoint's signing secret in `PAYMENT_WEBHOOK_SECRET`. Configure the Stripe customer portal for invoices, payment methods, plan changes and cancellation. The app displays Stripe's configured amount/currency and grants paid access only after authenticated provider state is synchronized. Read [Stripe Checkout subscriptions](https://docs.stripe.com/payments/checkout/build-subscriptions) and [webhook delivery](https://docs.stripe.com/webhooks).

`0004_plan_catalog` creates the four product plans on a fresh database without adding demo users or replacing existing plan records. Deployment must run all committed migrations, even when using an existing database.

The public edge must overwrite client-supplied `X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Request-Id`, and prevent direct access to the application origin. Set `TRUST_PROXY_MODE=single` only for that exact one-edge topology. The application requires one IP in both `X-Forwarded-For` and `X-Real-IP`, requires those values to agree, and accepts one canonical host, `http` or `https`, and one UUID request ID; missing, conflicting, or comma-separated values fail closed. It never selects an address from a forwarded chain. Next's Node server synthesizes `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Port`, and `X-Forwarded-Proto` before application code. Therefore exact `GET` requests to `/api/health`, `/api/health/live`, and `/api/health/ready` accept only that complete, internally consistent synthesized shape when both edge-only fields (`X-Real-IP` and `X-Request-Id`) and `Forwarded` are absent. Those direct container probes receive an application-generated request ID and no client identity. All public edge requests, including health requests, must contain the complete edge identity. Direct-origin blocking remains mandatory because caller-supplied synthesized fields cannot be distinguished at application level. Keep `TRUST_PROXY_MODE=none` when the process is reached directly; forwarded values are then ignored and the application generates its own request ID. Multi-proxy chains require a separately reviewed trust strategy. User/account-specific throttles remain separate from IP limits.

1. Create an isolated release database and set both `DATABASE_URL` and `NEXUS_TEST_DATABASE_URL` to disposable databases for verification. Never point test variables at production.
2. Run `npm ci --no-audit --no-fund`, `npm audit --omit=dev --audit-level=high`, and `./scripts/verify.ps1 -RequireDatabaseTests` (or the equivalent CI workflow).
3. Build one immutable image and scan it with the organization's container scanner. Record its digest and release identifier.
4. Stop local test writers and run `node scripts/test-environment.mjs migrations` against exact loopback `/nexus_test` to exercise the repository's populated migration and restore contract. Separately confirm a recent target-provider backup and tested point-in-time recovery path; the local rehearsal cannot prove managed-service recovery.
5. Run `npm run db:deploy` once as a release job using the new application artifact. Do not run `prisma migrate dev`, `db push`, or the demo seed in production.
6. Start the application behind a reverse proxy/load balancer. Terminate TLS there, set HSTS there after confirming the complete HTTPS domain scope, cap request bodies to approximately 10 MiB, enforce connection/time limits, and preserve streaming by disabling response buffering where appropriate.
7. Keep new instances out of traffic until `GET /api/health/ready` returns `200`. Configure process/container restarts from `GET /api/health/live`, not the database-aware readiness endpoint.
8. Smoke-test registration, email verification, login/logout, password reset, onboarding, discovery privacy, connection authorization, messaging, uploads, moderation/admin authorization, and any enabled provider with a production-like test account.
9. Verify structured logs reach the log sink, request IDs are searchable, alerts fire, and no credentials or personal request bodies are present.
10. Shift traffic gradually, watch error rate/latency/database saturation/provider failures, then record the release outcome.

Database changes must be backward compatible across the versions admitted during the controlled cutover. The current release retains synchronized database/Prisma compatibility defaults, but its high-impact lock/backfill migrations require a writer-drained maintenance window rather than an unconstrained rolling deploy. Prisma deploy migrations are forward-only. This release uses a forward-fix-only application cutover: never route traffic to an old image unless that exact predecessor artifact was retained and its post-migration schema contract was proven. Do not improvise a down migration; restore or corrective migrations require a reviewed incident plan.

## Health and observability

- `GET /api/health/live` returns `200` when the Node process can serve requests. It performs no database or provider I/O and is the container liveness target.
- `GET /api/health/ready` returns `200` only when a bounded, single-flight PostgreSQL transaction succeeds; the successful migration ledger exactly matches the release manifest names and checksums; required final tables, columns, indexes, and constraints exist; current legal and plan catalogs match the checked-in contract; the selected shared-throttle table is reachable; and registration configuration is valid. A deliberately closed registration mode remains ready and does not require an available launch cohort. The response contains only the release version and fixed component states, and returns `503` without exposing connection details when admission fails.
- `GET /api/health` is the compatibility alias for readiness.
- All probe responses use `Cache-Control: no-store`.

Application logs are one JSON object per line on stdout/stderr. API logs include a request ID, method, path, status, and duration. Sensitive field names, bearer credentials, environment assignments, and URL user-info are redacted; production error stacks are omitted. Treat log access as privileged even with redaction and configure retention according to the privacy policy.

## Docker Compose

The supplied Compose file is a guarded single-host development/evaluation stack, not a turnkey internet deployment. It binds PostgreSQL and the app to loopback by default, requires credentials from the git-ignored `.env`, runs migrations in a one-shot service, runs the app as a non-root user with dropped capabilities/read-only root filesystem, and persists database, upload, and Next cache data in named volumes.

Configure the existing repository-root `.env` with a unique local `AUTH_SECRET`, matching PostgreSQL/Compose URLs, and `ALLOW_INSECURE_PRODUCTION_PROVIDERS=true` for the deliberate local provider override, then run:

```powershell
docker compose up --build postgres migrate app
```

Demo data is destructive and opt-in. It deletes existing application rows before recreating fictional records. Run it only against a disposable local database:

```powershell
docker compose --profile demo run --rm seed
```

Inspect container health with `docker compose ps`; inspect application logs with `docker compose logs app`. Back up named volumes before removing them. `docker compose down` preserves volumes; `docker compose down --volumes` destroys them and is intentionally not part of normal operations.

## Database and recovery checks

- Alert on connection exhaustion, long transactions, replication/backup failures, storage growth, and migration failures.
- Use a transaction-pooling mode compatible with Prisma or a direct application connection as required by the chosen provider.
- The guarded repository rehearsal uses a generated owned schema inside exact disposable `/nexus_test` and covers fresh deploy, transactional conflict/preflight rollback, populated forward upgrades, exact names/checksums, critical definitions and final drift. Treat local results as release-candidate evidence only; repeat backup/PITR validation with the actual managed database service.
- Verify backups by restoring them, applying `npm run db:deploy`, and running read-only record/count checks plus the readiness endpoint.
- Never use absence from the UI as a deletion predicate. Review exact record IDs, ownership, dependencies, external objects, and rollback evidence before any cleanup.
