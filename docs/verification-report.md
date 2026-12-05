# Kinlume release verification — 10 September 2026

## Outcome

For the newer design, workflow and startup improvements, see the [16 September upgrade report](upgrade-verification-2026-09-16.md). The results and product boundaries below describe the earlier release.

The implemented application workflows build and pass the local automated checks below. This is a verified local release candidate, not approval to accept public customers or real payments. External service accounts, deployment operations and company policies still need the [launch checklist](launch-checklist.md).

## Implemented repairs

- Billing: plan comparison, usage, mock checkout, real Stripe Checkout/portal adapter, signed and deduplicated webhooks, payment-confirmed entitlements, renewal cancellation and reconciliation worker.
- Profile: full details, goals/skills/interests/needs/offers, per-field visibility, preserved lifecycle statuses, collision-safe catalog labels and private profile-photo upload.
- Accounts: password-confirmed JSON export, password changes with session revocation, and guarded account/content/upload deletion.
- Opportunities: detail pages, applications and owner review, applicant status/withdrawal, owner listing status, saved/my-listings/my-applications views, and save/unsave.
- Events: details, RSVP/waitlist, automatic promotion when a place opens, attendee-only meeting links, cancellation and conversation access revocation.
- Circles: direct detail loading, discussions/comments, summary, membership management, private invitation inbox, approval and explicit invitation consent.
- Messaging: visible-tab/focus refresh for conversations and Constellation discussion; draft/race protection; persisted mute/unmute and muted-notification suppression.
- Discovery: repeated-search loading fixes, real detail links, incoming AI prompt/objective preservation, fresh Compiler save state, and membership/attendance filters applied before pagination.
- Matching v2: consented evidence scoring, reciprocal need/offer fit, bounded personal-feedback weights, topic-diverse recommendations, targeted/rotating retrieval, privacy-safe live explanations, cross-date deduplication and atomic first-exposure metering.
- Connections: idempotent retries/acceptance/decline, safe reconnection, explicit pending/connected navigation, transactional safety checks and duplicate-proof feedback/introductions.
- Teams: objective-aware local fallback, global unique-person role assignment, actual skill coverage and visible gaps, and expiring owner-bound proposals saved exactly once without a second compiler charge or automatic invitations.
- Security/operations: private S3-compatible storage adapter, shared database rate limits, provider/configuration validation, safer email delivery failure handling, stronger readiness probes and a patched dependency vulnerability.

## Verification performed

| Check | Result |
| --- | --- |
| Prisma schema validation | Passed |
| ESLint | Passed |
| TypeScript | Passed, including the final production build |
| Unit/security/database integration | 372 passed across 45 files; no skipped tests |
| Production build | Passed with Next.js 16.3.3 |
| Desktop/mobile browser matrix | 23 passed; 37 intentional project/mutation-guard skips |
| Serialized state-changing browser journeys | 18 passed; no skips, no retries |
| Production dependency audit | Zero reported vulnerabilities |
| Visual review | Desktop compiler and mobile match detail reviewed for this upgrade; profile/billing/account screenshots reviewed in the preceding repair pass |

The browser matrix intentionally runs most functional cases once on Chromium; mobile navigation/layout has dedicated cases. Guarded mutation tests are enabled separately on the disposable database. The two browser counts include overlapping authorization checks and must not be added as unique scenarios.

The new matching browser journey uses two disposable accounts to generate a reciprocal private-goal match, inspect the v2 index, send a request, accept through the visible Connections navigation, reopen the connected state, compile a grounded React team, and save/replay the same proposal without another compiler charge or any invitations. An initially ambiguous text-area label and test-only response typing were corrected before the successful rerun.

All state-changing automated tests used loopback PostgreSQL `nexus_test`, mock AI/payment, captured test email and private local uploads. The production-mode browser server ran on port 3100. Real payments, real email delivery, vendor storage and a public deployment were not exercised. An authorization denial in the security tests is an expected result, not a failed test.

Reproduce locally from the project root:

```powershell
npm run db:local:start
node scripts/test-environment.mjs deploy
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs test
node scripts/test-environment.mjs build
node scripts/test-environment.mjs e2e
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs journeys
node scripts/test-environment.mjs seed
```

The helper validates a loopback database explicitly named `nexus_test`; never weaken that guard or point it at customer data. Run database tests and Prisma generation/build sequentially on Windows to avoid locking the native Prisma engine DLL.

## Local application data

The existing local `nexus` database received only the reviewed additive migrations: shared rate-limit table, missing plan catalog records and Circle invitation-consent column. Existing plan records are not overwritten. The actual application database was not demo-seeded and no existing business/user accounts were deleted by testing.

The matching-v2 upgrade required no schema migration. The local development app was restarted at `http://127.0.0.1:3000`; its readiness endpoint confirmed database `up` and schema `current` after verification.

The current local configuration still uses mock AI/payment, console email and local storage. Console email does not deliver verification or password-reset messages. Configure and validate the real providers before public use.

## Remaining launch work and product boundaries

- Supply the host, canonical HTTPS domain, private PostgreSQL service and company-owned provider credentials. Validate Stripe test-mode lifecycle/webhooks, sender-domain email delivery, S3 access and AI behavior in staging.
- Configure trusted proxy headers, logs/alerts, billing reconciliation, backups with a tested restore, rollback and incident ownership. Docker was unavailable on this machine, so container execution was not locally verified.
- Replace/review company-specific privacy, terms, contact, payment/refund and retention policies. Assign human moderation; the built-in automated moderation is only a small sensitive-text rule filter.
- Voice/video calls, OAuth sign-in, native/background push and typing/presence are not shipped. Opportunity/event owners can manage lifecycle status but general post-creation metadata editing is not currently offered. This verification is not a claim that every possible startup feature exists or that no undiscovered defects remain.

See [operations](operations.md) and [billing setup](billing.md) for deployment contracts and live-service acceptance checks.

For the algorithm contract and a two-account manual validation checklist, see [matching v2](matching.md). Fixture correctness does not demonstrate superior real-world match quality or production-scale load handling. Validate those with representative staging data and early-user outcomes before broad rollout.
