# Kinlume launch checklist

The latest locally verified release candidate is the 29 September 2026 Task 8 build. Older reports, including the [verification report](verification-report.md), are historical snapshots and are not evidence for the current artifact. A public launch additionally requires the real deployment checks below; local mock-provider tests cannot prove external delivery, payment or hosting behavior.

## Current local evidence — 29 September 2026

- The guarded PostgreSQL 15 migration, populated-upgrade, backup/restore, exact-history and final-schema rehearsal passed against exact loopback `/nexus_test`.
- The canonical test gate passed 823 tests with zero skips: 712 unit/security tests and 111 serial database-integration tests.
- The non-mutating Chromium lane passed 30 tests; 54 mutation-gated tests were intentionally skipped by that lane.
- The state-changing browser journeys passed 27 tests with one worker and zero retries, followed by the required deterministic reseed.
- Lint, strict type checking and the standalone production build passed. The matching root and standalone build ID was `QF11WSbsTjr3cKpYS4tUq`.
- These checks used local/mock AI, payment, email and storage providers. Live external-provider delivery, public hosting, production traffic and scale remain deployment acceptance work.

## Deployment configuration

- Select the host, canonical HTTPS domain and PostgreSQL service. Configure a secret manager, least-privilege database user, backups and a tested restore path.
- Set a generated `AUTH_SECRET` and matching `NEXTAUTH_URL` / `NEXT_PUBLIC_APP_URL`.
- Set `RATE_LIMIT_PROVIDER=database`; deploy all migrations with `npm run db:deploy`. Plan catalog installation is non-destructive and does not require demo users.
- Configure a verified sender with `EMAIL_PROVIDER=http`, `EMAIL_API_KEY`, and `EMAIL_FROM`. Verify registration, email verification, resend and password recovery from a real staging mailbox.
- Set the S3 endpoint, bucket, region, access key and secret. Keep the bucket private. Verify authenticated upload/read/delete and denied access after privacy changes.
- Configure Stripe products, fixed monthly prices, webhook secret and customer portal using [billing.md](billing.md). Run test-mode payment, failure, renewal, plan-change and cancellation journeys before selecting live keys. Configure reconciliation and webhook-failure alerts.
- Configure the chosen AI provider/model and verify quotas, timeouts and the authorized-record boundary. Never expose provider keys in browser code.
- Keep `ALLOW_INSECURE_PRODUCTION_PROVIDERS=false` in public production. Demo accounts and capture/console email are local-only.
- Assign human moderators, reporting/escalation procedures and response targets. The built-in automated moderation is only a small rule-based sensitive-text filter; it is not comprehensive abuse, fraud or content-safety detection. Assess a dedicated moderation service against the community's risk before opening registration.

## Release acceptance

Run lint, TypeScript, dependency audit, schema validation, unit/security/integration tests, production build, and desktop/mobile browser journeys against disposable infrastructure. On Windows the local database helper is documented in [tests/e2e/README.md](../tests/e2e/README.md).

With application writers stopped, run `node scripts/test-environment.mjs migrations` against exact loopback `/nexus_test`. The generated-schema rehearsal verifies a fresh deploy, representative populated forward upgrade, transactional failure rollback, exact manifest history/checksums, critical custom definitions, media admission shape, and final Prisma drift. Rerun it for the release candidate and separately test backup/PITR recovery on the selected managed database service. The cutover is forward-fix only unless an exact predecessor artifact and its schema compatibility have independently passed.

Build one immutable artifact. If using Docker, run and scan the actual container on a Docker-enabled host; a successful Next.js build alone does not verify the container. Inject build-time deployment version/action encryption settings using the host's secure build mechanism when required for rolling releases.

After deployment, verify `/api/health/live` and `/api/health/ready`, TLS, proxy trust headers, log delivery, alerts, database capacity and rollback. Use staging accounts to test the actual external services. Review privacy/terms, business contact details, payment/refund policy, moderation ownership and security/backups/payment-record retention.

## Scope of the shipped product

The release adds billing/checkout, automatic message refresh, full profile/graph/photo editing, applicant review, event attendance management, Circle discussions and membership consent, account export/password/deletion, private object storage and shared throttling. Messaging uses periodic refresh while the tab is visible. Voice/video calls, native/background push, typing/presence, and OAuth sign-in remain outside the shipped feature set. Notification delivery preference values are not exposed as working settings until their delivery consumers exist.

See [operations.md](operations.md) for the runtime, migration, observability and recovery contract. Provider credentials and final company policies must be supplied by the deployment owner.
