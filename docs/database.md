# Database and identity graph

PostgreSQL is the system of record and Prisma owns the application schema. IDs are opaque strings and timestamps are stored in UTC.

## Graph structure

The user identity graph is normalized around reusable entities (`Goal`, `Skill`, `Interest`, `Need`, `Offer`, `Project`, `Intent`) and explicit join models. Join rows carry privacy, proficiency, priority, or status metadata where the relationship is richer than membership.

Profiles hold presentation-safe identity data. Authentication records, moderation records, audit logs, AI requests, billing, and internal reputation signals are separate from public profile reads.

## Relationship lifecycle

`Match` records a scored recommendation and its factor snapshot. A `ConnectionRequest` records intent and shared context. Acceptance creates a `Connection`, `Relationship`, and connection-only `Conversation`. Feedback updates relationship history and can become a ranking signal without rewriting the original score.

Anonymous introductions remain distinct conversations until both participants consent to reveal. Blocks and safety restrictions are checked before recommendation, profile projection, connection, and messaging queries.

## Indexing

Indexes prioritize active discovery, unread notifications, conversation pagination, opportunity filters, moderation queues, analytics time ranges, and join-table lookups. Unique constraints prevent duplicate graph edges, active memberships, applications, event RSVPs, blocks, and participant rows.

## Search and privacy

Search returns an authorized projection rather than raw models. Exact coordinates are not stored in public profile fields; the product uses city/region and coarse radius buckets. Private or `MATCHING_ONLY` graph data may influence an authorized rank calculation but is never copied into a public explanation.

## Migrations

Use `npm run db:migrate` only for local development. Production uses `npm run db:deploy`, which applies committed migrations without destructive drift reconciliation.

For release rehearsal, stop application writers and run `node scripts/test-environment.mjs migrations` only against the disposable loopback database named exactly `nexus_test`. Choosing that action is the writer-drain attestation. The guard rejects other hosts, database names and query options, verifies zero competing sessions, creates a generated fixed-prefix schema only after collision checks, and drops only that exact owned schema in `finally`. Child processes receive a minimal environment plus explicit libpq settings; caller schemas and arbitrary command passthrough are forbidden. Pin `NEXUS_PG_BIN` to client tools matching the server major version when multiple PostgreSQL installations exist.

The rehearsal verifies the immutable release manifest against literal migration bytes before database work. It then exercises a fresh Prisma deploy and a representative populated forward upgrade, including transactional ambiguous-referral and private-media preflight failures, deterministic reconciliation, legacy media conversation scoping/admission, exact successful migration names and checksums, critical composite-FK/trigger/function definitions, final schema/catalog invariants, and zero-difference Prisma datamodel comparisons. Recent high-impact migrations acquire bounded table locks inside explicit transactions; schedule the real deploy in a writer-drained maintenance window. Compatibility defaults remain intentionally synchronized between Prisma and PostgreSQL for mixed-version writes. This is a forward-fix-only cutover: do not deploy an old image unless that exact artifact and schema compatibility were separately retained and proven. Managed backup integrity, point-in-time recovery, hosted-provider behavior, and public deployment remain separate gates.

## Windows development without Docker

Run `npm run db:local:init` when Docker is unavailable and PostgreSQL 15 or newer is installed. The guarded PowerShell bootstrap creates a project-owned cluster under `.nexus-local/postgres`, binds it to loopback port `55432`, generates a SCRAM credential, creates separate `nexus` and `nexus_test` databases, and updates the git-ignored `.env` URLs. It never adopts, resets, stops, or changes an existing PostgreSQL service.

Use `npm run db:local:start`, `npm run db:local:stop`, and `npm run db:local:status` for its lifecycle. The local state and credentials are intentionally excluded from version control.

These lifecycle commands are Windows-only and operate only on the signed repository-local data directory. `status` exits nonzero when the cluster is stopped or uninitialized. The bootstrap refuses foreign, partial, redirected, version-mismatched, or configuration-drifted state rather than adopting or resetting it. Set `NEXUS_PG_BIN` to the matching PostgreSQL `bin` directory if automatic discovery is insufficient. Treat `.nexus-local/postgres/credentials.json` and `.env` as local plaintext secrets even though the script applies restrictive Windows ACLs where possible.

After the first initialization, apply the committed schema with `npm run db:deploy`. If the database is disposable, create deterministic demo data with `npm run db:seed -- --confirm-demo-data`. The confirmation is required because the demo seed deletes existing application rows before recreating fictional records, and it refuses to run when `NODE_ENV=production`. Use the dedicated `nexus_test` URL only for integration tests; those tests intentionally create and remove their own records.
