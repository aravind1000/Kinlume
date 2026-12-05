# Kinlume product upgrade - 16 September 2026

This report supersedes the feature boundaries in the [10 September report](verification-report.md). It records local implementation and verification, not public-launch approval.

## Connected product improvements

- Refreshed Kinlume branding, navy/teal light and dark themes, responsive marketing and product layouts, and an interactive goal preview on the landing page.
- Keyboard-accessible navigation search, mobile notification/theme controls, visible Journeys/Constellations/membership navigation, and retryable logout failures.
- Home overview with a real profile-signal checklist, upcoming events and waiting-list status, and a saved-people shortcut. Active journeys come from the signed-in account instead of the public journey catalog. Optional section failures no longer hide the whole dashboard; failed sections can be retried.
- Saved people now have their own persistent collection. Loading saved people does not consume a fresh discovery allowance, and privacy/block eligibility is rechecked.
- Opportunity owners can edit metadata, clear optional fields, manage status and review applications without losing existing applications or changing stable URLs. Closed saved listings remain available for removal.
- Event owners can edit schedule, details and capacity. Capacity increases promote the waiting list; changes notify attendees; private meeting details remain protected. Hosting and past-event views, share controls and privacy-safe calendar downloads complete the event workflow.
- Message history can be paged backward, with drafts retained by conversation. Own text messages can be edited or deleted with confirmation, authorization and moderation checks. Edits are labelled, notification previews are refreshed, and deleted cursor anchors remain valid. Latest messages poll automatically; loaded older history has an explicit refresh action.
- Profile projects now display their stored titles and descriptions. Public projects found in search open readable details instead of looping back to the same search.
- Shared resource dialogs provide focus containment/restoration, Escape handling and protection against dismissal during an in-flight save.
- Requests have bounded timeouts and recoverable errors without automatically replaying potentially successful mutations. Existing Circle removal restrictions and message/admin pagination were repaired.
- Saving the same Constellation proposal concurrently now recognizes PostgreSQL serialization/deadlock errors from raw locking queries and retries only these known transaction aborts, with the existing three-attempt limit. Other SQL errors are not retried.

## Startup repairs

The managed local PostgreSQL instance was stopped at the start of this run. It was started without reinitializing or seeding the application database. `npm run dev:local` now starts the existing managed instance when the configured URL matches the project's local database contract, then launches the application. External database configurations are left alone.

`npm start` now uses the standalone production output correctly, stages public/static assets, rejects stale or incomplete builds, and preserves the application-root working directory used by local uploads and test email capture. It honors explicit port/host settings and does not silently enable insecure production providers.

## Verification results

| Check | Result |
| --- | --- |
| Prisma schema validation | Passed |
| ESLint | Passed |
| TypeScript | Passed, including production build |
| Unit/security/database integration | 474 passed across 57 files; no skips |
| Production build | Passed; Next.js 16.3.3 |
| Desktop/mobile browser matrix | 27 passed; 39 intentional project/mutation-guard skips; no retries |
| Serialized state-changing browser journeys | 19 passed; no skips and no retries |
| Production health checks | Liveness alive; readiness ready, database up, schema current |
| Production dependency audit | Zero reported vulnerabilities |

The browser matrix deliberately skips state-changing cases unless the guarded mutation run is enabled; most functional checks run once on desktop and mobile-specific cases run separately. Matrix and mutation journey counts overlap and should not be added as unique scenarios. Authorization failures asserted by security tests are expected denials.

The mutation run exercised onboarding/email verification, matching and one-time team proposal saving, account/profile/photo/password/export/deletion, demo billing, opportunity edits/applications/reviews, event edits/RSVP/calendar privacy, saved-people persistence/removal, private Circle invitation consent/discussions, and a two-person connection with message send/edit/delete and retained unsent drafts. Provider behavior in these runs was local/mock, not live vendor delivery.

Twelve desktop/mobile marketing, login and home layouts were checked across light and dark themes, with no horizontal overflow in those captures. Visual review corrected an overlapping decorative marketing label and a mis-sized dashboard match score. Local screenshots are preserved under `.nexus-data/verification/2026-09-16/`.

The final production bundle was rechecked visually for both fixes: the desktop score is readable at 23px and the mobile preview no longer contains overlapping decorative labels. Final crops are `final-desktop-dark-match.png` and `final-mobile-light-preview.png` in that directory.

## Reproduce verification

```powershell
npm run db:local:start
node scripts/test-environment.mjs inspect
node scripts/test-environment.mjs deploy
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs test
npm run lint
npm run typecheck
node scripts/test-environment.mjs build
node scripts/test-environment.mjs e2e
node scripts/test-environment.mjs seed
node scripts/test-environment.mjs journeys
node scripts/test-environment.mjs seed
npm audit --omit=dev --audit-level=high
npm run dev:local
```

Database tests and production builds should run sequentially on Windows: a running Next server may hold the native Prisma DLL that generation needs to update. Stop the project's server before rebuilding, then restart it after verification.

## Data and production boundaries

All mutation fixtures use the guarded loopback `nexus_test` database, mock AI/payment, captured email and private local uploads. The actual application database is not demo-seeded. Production-mode browser checks use port 3100; local development uses port 3000.

The disposable fixtures were restored after the successful journeys. Kinlume was restarted with `dev:local` at `http://127.0.0.1:3000`. Its landing page returned HTTP 200 with Kinlume branding; live health reported `alive`, and readiness reported database `up` and schema `current` against the existing application configuration.

Real email delivery, Stripe lifecycle/webhooks, S3-compatible storage, AI-provider behavior, public deployment and large-scale capacity require staging credentials and deployment-specific validation. Docker is unavailable on this machine. Voice/video calls, OAuth login, typing presence and native/background push are not shipped features. No assertion is made that there can be no undiscovered defects.

Follow the [launch checklist](launch-checklist.md), [operations guide](operations.md) and [billing setup](billing.md) before accepting public customers or real payments.
