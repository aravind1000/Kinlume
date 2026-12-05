# Kinlume end-to-end tests

The suite assumes the deterministic Prisma seed and the local mock providers.
Production-mode email-verification E2E uses the explicit `EMAIL_PROVIDER=capture` test adapter. It writes short-lived messages under the git-ignored `.nexus-data/email-capture` directory; the onboarding fixture removes the capture file during cleanup. Never select this provider for a public deployment.

Use the guarded runner from the repository root. It reads the configured test URL, refuses every database except exact loopback `/nexus_test`, starts the production standalone artifact on owned port 3100, and cleans up its exact process tree:

```powershell
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs e2e
```

Normal runs cover public pages, authentication, discovery, authorization, responsive layouts, and accessibility smoke checks. The default app origin is `http://localhost:3000`, matching `playwright.config.ts`; override it with `NEXUS_E2E_APP_URL` when the server is exposed elsewhere.

State-changing registration/onboarding, identified and anonymous connection, message, feedback, billing/account, referral, Circle, event, opportunity, Human Compiler, and Constellation journeys are opt-in. The onboarding case also proves that an unverified account can finish onboarding but is denied member APIs until the captured emailed-link UI verifies it. The seeded-account journeys deliberately change the disposable database. Reseed immediately before running them, and always reseed again afterward even when a journey fails:

```powershell
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs journeys
node scripts/test-environment.mjs seed
```

The guarded `journeys` action sets mutation opt-in, forces one worker with retries disabled, and starts the application with the same verified disposable database. Direct fixtures also refuse to run unless `NEXUS_TEST_DATABASE_URL` identifies the server database, so cleanup cannot silently target another environment. Demo credentials come from the deterministic seed and are documented only in the local-development README.

## CI ordering

On the repository-local Windows database, `node scripts/test-environment.mjs inspect` checks the target without printing credentials. Fixed `validate`, `migrations`, `deploy`, `seed`, `test`, `build`, `e2e`, and `journeys` actions inject only local test providers and refuse any database except loopback `/nexus_test`; extra command arguments are rejected. The production-mode browser server uses port 3100 and refuses to reuse another server.

Run the normal Chromium and mobile matrix first with mutations disabled. Then reseed the disposable E2E database and run mutation cases in a single worker with retries disabled:

```powershell
node scripts/test-environment.mjs e2e
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs journeys
node scripts/test-environment.mjs seed
```

Do not enable mutations on the normal matrix or run state-changing files in parallel: later cases depend on an intentional order and change seeded inbox, connection, billing, and resource state. The guarded action owns that ordering. Browser screenshots, traces, captured emails, session state, and database dumps are test artifacts and must not be committed or published.
