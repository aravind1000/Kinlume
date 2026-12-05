# Kinlume

> Meet the people you didn't know you needed.

Kinlume is an AI-native social network organized around goals, needs, abilities, interests, intentions, and compatibility—not followers or an infinite feed. It actively recommends a small number of people, opportunities, Circles, events, and multi-person Constellations, then explains the mutual value behind each recommendation.

This repository is a production-oriented full-stack MVP. It uses real relational records, server-side authorization, deterministic matching, contextual connection requests, relationship-aware messaging, structured AI boundaries, privacy controls, moderation, analytics, plans, and realistic seeded data. Every paid/external dependency has a local provider.

## Stack

For Gmail SMTP, Gemini, Stripe/Razorpay, Business plans and deployment worker setup, follow the [real integration guide](docs/integrations.md). Start with `npm run integrations:check`; it checks configuration without sending email or making external requests.

- Next.js App Router, React, strict TypeScript, Tailwind CSS
- PostgreSQL 15+ (Compose uses 17) and Prisma ORM
- Signed HTTP-only cookie sessions and BCrypt password hashing
- Zod input and AI output validation
- Deterministic matching strategy with replaceable ranking contract
- OpenAI-compatible AI provider plus deterministic mock provider
- Provider-neutral email, storage, payments, moderation, and realtime interfaces
- Vitest unit/integration tests and Playwright browser tests
- Docker, Compose, and GitHub Actions verification

## Product surfaces

- Conversational onboarding and privacy-aware identity graph
- Today's Kinlume, Discover, transparent match detail, save/pass/connect
- Contextual connection requests, acceptance, editable AI introduction
- Connection-only conversations, private sanitized images, older history, own-message editing/deletion, preserved drafts, message state, reactions, mute/block/report
- Needs, offers, opportunities, applications, experts, and referrals
- Kinlume Agent grounded in authorized people/opportunity/community records
- Human Compiler and goal-oriented Constellations
- Circles, events, journeys, notifications, and global `Ctrl/Cmd + K` search
- TrustScore categories, connection feedback, and relationship memory
- Role-protected moderation/admin dashboard and north-star analytics
- FREE, PRO, ELITE, and BUSINESS plan enforcement, local demo billing and Stripe Checkout/portal
- Responsive light/dark UI and PWA metadata
- Personal home checklist, upcoming events, and independent recovery when one recommendation service is unavailable
- Saved people collection with direct navigation URLs and working bookmark removal
- Owner editing for opportunities/events, hosting and past-event views, calendar downloads, and event sharing
- Keyboard-operated command palette, accessible create/edit dialogs, and responsive navy/teal design

See the [16 September upgrade report](docs/upgrade-verification-2026-09-16.md) for implemented repairs, verification evidence, and remaining external-provider launch requirements.

## Quick start

Prerequisites: Node.js 22.18+ and PostgreSQL 15+ (PostgreSQL 17 is used by Compose).

Use the repository-root `.env` as the single local configuration file. Create it if missing, or edit the existing file without overwriting its secrets. Configure the database and required environment values below before running migrations.

```bash
npm install
npm run db:generate
npm run db:migrate
npm run db:seed -- --confirm-demo-data
npm run dev
```

Open `http://localhost:3000`.

The demo seed is intentionally explicit because it deletes existing application rows before rebuilding the fictional community. Use it only with a disposable local database; omit it when you want an empty database for real registration flows.

On Windows PowerShell, open the configuration file with:

```powershell
notepad .env
```

### Database on Windows without Docker

If PostgreSQL 15 or newer is installed, Kinlume can create an isolated repository-local cluster. It listens only on `127.0.0.1:55432`, stores its generated credential in the git-ignored `.nexus-local` directory, and updates only the git-ignored `.env` file:

```powershell
npm run db:local:init
npm run db:deploy
npm run db:seed -- --confirm-demo-data
npm run dev
```

The initializer is safe to rerun. It does not modify or stop other PostgreSQL services.
It fails closed if the managed directory is unmarked, incomplete, redirected through a junction/symlink, uses a different PostgreSQL major version, or no longer has the expected loopback/SCRAM configuration. If PostgreSQL tools are installed in a nonstandard location, set `NEXUS_PG_BIN` to that version's `bin` directory for the command. The generated credential is stored in plaintext only in the ignored `.nexus-local/postgres/credentials.json` and `.env` files; the script restricts their Windows ACLs where possible, so do not share or copy either file.

Once the local database is initialized, use `npm run dev:local` for everyday startup. It starts the existing managed PostgreSQL cluster and then the app. It never initializes, migrates, or seeds the database and leaves external database configurations under your control. Open `http://localhost:3000` after the server reports ready.

### Database with Docker

```bash
docker compose up -d postgres
npm run db:migrate
npm run db:seed -- --confirm-demo-data
npm run dev
```

For the guarded single-host Compose stack, configure `AUTH_SECRET` and the database password/URLs in `.env`, and set `ALLOW_INSECURE_PRODUCTION_PROVIDERS=true` only for this local mock-provider evaluation. Then run PostgreSQL, the one-shot migration job, and the app:

```bash
docker compose up --build postgres migrate app
```

To opt into destructive demo data on that disposable Compose database:

```bash
docker compose --profile demo run --rm seed
```

## Demo accounts

The six user personas use password `NexusDemo123!`; the admin account uses the separate password shown below.

| Persona | Email |
| --- | --- |
| Founder | `founder@nexus.local` |
| Engineer | `engineer@nexus.local` |
| Designer | `designer@nexus.local` |
| Mentor | `mentor@nexus.local` |
| Recruiter | `recruiter@nexus.local` |
| Creator | `creator@nexus.local` |
| Admin | `admin@nexus.local` (password `NexusAdmin123!`) |

These credentials are development-only. The seed creates at least 50 fictional users plus goals, skills, interests, needs, offers, opportunities, Circles, events, connections, messages, recommendations, and analytics so the home/discovery flows are useful immediately.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run dev:local` | Start the existing managed Windows database, then the development server |
| `npm run build` | Generate Prisma Client and create a production build |
| `npm start` | Stage public/static assets and serve the matching standalone production build |
| `npm run lint` | Run Next.js/TypeScript ESLint rules |
| `npm run typecheck` | Run strict TypeScript checking |
| `npm test` | Run an ad hoc Vitest pass; this is not the release database gate |
| `node scripts/test-environment.mjs test` | Run the canonical bounded unit/security and serial database-integration lanes against exact loopback `/nexus_test` |
| `npm run test:integration` | Run API/service integration tests for development; use the guarded command above for release verification |
| `npm run test:e2e` | Run the developer Playwright harness; use the guarded browser commands in `tests/e2e/README.md` for release verification |
| `npm run db:migrate` | Create/apply a local development migration |
| `npm run db:deploy` | Apply committed migrations without creating new ones (production and Windows bootstrap) |
| `npm run db:seed -- --confirm-demo-data` | Delete application rows and recreate the deterministic development-only demo community |
| `npm run db:local:init` | Initialize/start the isolated Windows PostgreSQL cluster and configure `.env` |
| `npm run db:local:start` | Start the initialized repository-local PostgreSQL cluster |
| `npm run db:local:stop` | Stop only the repository-local PostgreSQL cluster |
| `npm run db:local:status` | Show repository-local PostgreSQL readiness |
| `npm run storage:cleanup -- --limit=100` | Run one fenced batch of expired/orphaned private-object cleanup |
| `npm run media:reconcile -- --limit=100` | Dry-run inventoried legacy avatar/message-image reconciliation |
| `npm run media:reconcile -- --apply --confirm=RECONCILE_SANITIZED_MEDIA --limit=100` | Sanitize and atomically replace one guarded legacy-media batch |
| `npm run media:sharp-smoke` | Exercise Sharp decode/rotate/re-encode/metadata stripping in the current runtime |
| `node scripts/test-environment.mjs migrations` | Rehearse fresh deploy and populated forward upgrade in an owned temporary schema inside exact loopback `/nexus_test` |

`npm start -- --port 3000 --hostname 127.0.0.1` overrides the production listener. `PORT` and `HOSTNAME` environment variables are also supported. A production process requires valid production settings; use `dev:local` for the normal local mock-provider environment. The standalone launcher preserves the project-root upload and capture directories and refuses an incomplete or mismatched build.

On PowerShell, `./scripts/verify.ps1` always runs guarded schema validation, lint, strict type checking, the bounded unit/security and serial database-integration lanes, and the guarded production build. The retained `-RequireDatabaseTests` switch is accepted only for command-line compatibility and does not change behavior. Release verification always requires a readable `NEXUS_TEST_DATABASE_URL` resolving to exact loopback `/nexus_test` and fails closed otherwise. Use `node scripts/test-environment.mjs test` directly for the canonical full test gate.

Before the guarded migration rehearsal, stop application writers and make `/nexus_test` disposable. Selecting the fixed `migrations` action is the writer-drain attestation; the command also verifies there are no competing sessions, refuses any non-loopback or differently named database, generates an unguessable `nexion_rehearsal_*` schema, and removes only that exact schema in `finally`. It verifies manifest bytes before touching database state, runs fresh and populated paths, checks exact applied checksums and critical database definitions, rehearses legacy-media preflight rejection/admission, and performs Prisma drift checks. Use PostgreSQL client tools matching the server major version (`NEXUS_PG_BIN` can pin the directory). Migrations are forward-only and this cutover is explicitly forward-fix only; an old image must not be redeployed until its exact artifact and schema compatibility have been separately proven. Managed backup and point-in-time recovery remain separate release gates.

## Environment

Keep local configuration in the repository-root `.env`; never commit it or create additional environment files with competing values.

| Variable | Required | Local default behavior |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection URL |
| `NEXUS_TEST_DATABASE_URL` | Tests only | Disposable PostgreSQL database used by integration tests |
| `AUTH_SECRET` | Yes | Generate at least 32 random bytes (43+ base64url characters); signs sessions/tokens |
| `NEXTAUTH_URL` | Yes | Canonical server URL |
| `NEXT_PUBLIC_APP_URL` | Yes | Canonical browser URL |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` | No | `mock`; no key required |
| `STORAGE_*` | No | local upload adapter |
| `PAYMENT_PROVIDER`, `PAYMENT_SECRET` | No | mock checkout/subscription adapter |
| `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` | No | console delivery adapter; external delivery requires a verified sender identity |
| `LOG_LEVEL` | No | structured `info` logs |
| `TRUST_PROXY_MODE` | No | `none`; public production requires the documented single-edge `single` topology |
| `RATE_LIMIT_PROVIDER` | No | `memory`; public multi-instance production requires `database` |
| `ALLOW_INSECURE_PRODUCTION_PROVIDERS` | Local evaluation only | Explicitly permits mock/console/local providers in a production-mode process; never enable publicly |

When an external provider is selected, its credentials are required as one validated set; the server will not silently fall back because a key is blank. Production additionally requires a database, a non-example auth secret, matching canonical origins, and HTTPS except for explicit loopback testing. Mock AI/payment, console email, and local storage are rejected in production unless `ALLOW_INSECURE_PRODUCTION_PROVIDERS=true` is deliberately set; never use that override for a public launch. Compose-only database and bind variables are declared in `docker-compose.yml` and configured in `.env`. Build-time multi-instance settings and provider-specific launch requirements are covered in [production operations](docs/operations.md).

## Architecture

The MVP is a modular monolith. API handlers validate transport input; application services authorize and orchestrate work; pure domain modules own matching/privacy/plan/reputation rules; Prisma persists the graph; providers isolate external systems. This keeps one transactional boundary today while preserving clean extraction points for ranking, realtime delivery, semantic search, and billing.

API responses use one envelope:

```json
{ "data": {}, "meta": {} }
```

Errors are stable and do not expose production stack traces:

```json
{ "error": { "code": "FORBIDDEN", "message": "You cannot perform this action", "details": {} } }
```

See [architecture](docs/architecture.md), [database](docs/database.md), [matching](docs/matching.md), [AI](docs/ai.md), [security](docs/security.md), [private image operations](docs/private-media.md), [account deletion operations](docs/account-deletion.md), and [product](docs/product.md).

## Deployment

1. Complete the deployment-specific checks in [production operations](docs/operations.md), including Stripe test-mode purchases/webhooks and private S3 upload/read/delete using your credentials.
2. Provision PostgreSQL with backups/PITR and configure deployment secrets.
3. Run the full release gate against a disposable database and build one immutable image.
4. Run `npm run db:deploy` once as a release job. Never run the demo seed in production.
5. Start the image behind a TLS reverse proxy, using `/api/health/live` for liveness and `/api/health/ready` for traffic readiness.
6. Complete the production smoke tests, log/alert verification, gradual traffic shift, and rollback record in the runbook.

The Next.js image is emitted in standalone mode and runs as a non-root container user with a container liveness check. CI validates dependencies, migrations, explicit demo seed data, lint, types, tests, build, the Docker artifact, desktop/mobile browser contracts against the production server, and serialized state-changing E2E journeys against disposable PostgreSQL databases.

## MVP boundaries

- Messages refresh from the shared database every five seconds while visible and on focus. True push delivery and typing/presence require a future shared transport.
- Local private images use a single-instance filesystem plus fenced database inventory/cleanup. Durability depends on a backed-up persistent volume; ephemeral or multi-instance production requires the private S3-compatible adapter, reconciliation, scheduler, and staging revocation proof.
- AI, email, moderation, payment, and storage work locally through deterministic providers; production vendor adapters and webhook verification must be configured before launch.
- PostgreSQL fuzzy/text search is implemented. Semantic retrieval and pgvector ranking remain an extension point.
- Messaging supports 1:1 text and sanitized private JPEG/PNG/WebP images. PDF/arbitrary files, group messaging, voice, and video remain deliberately unsupported until their scanning and realtime infrastructure exists.
- Password-authenticated account export/deletion and password changes are available in Settings. Organization-specific retention/legal policy, external provider credentials, delivery monitoring, backups and deployment smoke tests remain operator responsibilities. OAuth login, voice/video calls and push notifications are not shipped features.

## Security notes

Do not use the seeded users or mock providers in production. Keep exact location out of profile fields, use HTTPS-only secure cookies, constrain uploads, validate the per-request nonce CSP against deployed asset origins, and use `RATE_LIMIT_PROVIDER=database` for public deployments. Set `TRUST_PROXY_MODE=single` only for one edge that overwrites all documented forwarding headers and blocks the application origin; otherwise keep it `none`. Admin changes and security-sensitive mutations are audited.

Read [docs/security.md](docs/security.md) before deployment.
