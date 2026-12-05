# Private image operations

Kinlume avatars and conversation images are private, revocable objects. Browsers receive only opaque `/api/media/:id` handles; provider names, object keys, checksums, ownership, sanitizer state, and cleanup claims never appear in API projections.

## Accepted media

Only JPEG, PNG, and WebP images from 1 byte through 8 MiB are accepted. The Node runtime decodes each image with bounded concurrency and pixel limits, rejects animated/multi-page or mismatched formats, rotates it, strips metadata, converts it to sRGB, fits it within 2048 by 2048 without enlargement, and writes WebP quality 82. Sanitized output is capped at 2 MiB and then sent through the configured image-moderation provider. PDF and arbitrary-file uploads are deliberately unsupported.

Uploads create database inventory before provider I/O. Avatar replacement and attachment finalization compare and lock the current database state before switching references; prior bytes are queued for durable deletion and are never deleted inline. Message images are staged for a bounded time and become readable only when atomically attached to a committed message.

Authorized reads are deliberately uncacheable. The service authorizes before storage I/O, verifies the exact byte size and SHA-256 checksum, then reauthorizes before returning the response. Raw `<img>` elements are intentional because `/_next/image` would create a cache path that cannot honor immediate block, deletion, membership, or privacy revocation.

## Cleanup worker

Run the fenced one-shot cleanup from a scheduler:

```bash
npm run storage:cleanup -- --limit=100
```

The worker claims expired pending/staged objects, requested deletions, abandoned attached inventory, and expired in-progress claims. Provider deletion occurs outside database transactions. Lease, fence, and object claim must still match before finalization. Failures use bounded backoff and become terminal after eight attempts.

Administrators can inspect the redacted queue under **Admin → Operations**. Retrying a terminal item requires password step-up scoped to `DEAD_LETTER_RETRY`, resets only that row to `DELETE_PENDING`, and writes a privacy-minimized audit record.

The Compose `operations` profile includes the non-root, read-only `storage-cleanup-worker`. With local storage it mounts the same `nexus_uploads` volume as the application. Production schedulers must enforce a suitable cadence and alert on unhealthy `storage-object-cleanup` runs, overdue cleanup, and dead letters.

## Legacy reconciliation

Dry-run first:

```bash
npm run media:reconcile -- --limit=100
```

Apply only during the documented writer-drained cutover:

```bash
npm run media:reconcile -- --apply --confirm=RECONCILE_SANITIZED_MEDIA --limit=100
```

The command never fetches an editable or remote profile URL. It reads only object keys already linked by internal inventory, sanitizes/moderates into a new opaque object, and compare-and-swaps the profile or live message attachment. Deleted, changed, unmatched, or unavailable records remain fail-closed. Repeat while `continuationRequired` is true.

A complete, failure-free apply with zero unmanaged active avatars and zero unmatched live attachments records `WorkerRun.name = private-media-reconciliation` with database-clock healthy-check and healthy-apply timestamps. Partial, failed, dry-run, or unclean scans never update that admission marker.

Public production readiness requires that marker and a recent successful, fully drained `storage-object-cleanup` run. It also performs bounded fail-closed probes for unmanaged/unsanitized active avatars, unsanitized live message attachments or wrong conversation scope, expired upload stages or claims, due deletions, and terminal cleanup failures. The explicit insecure-provider override bypasses these seeded-demo checks only when the canonical application URL is loopback; it cannot bypass them on a public origin.

## Production gates

Before enabling writes publicly:

- drain/disable predecessor media writers and apply the additive migration;
- configure and verify a private S3-compatible bucket, least-privilege IAM, encryption, retention, and read/write/delete behavior;
- calibrate the real image-moderation provider on representative staging data;
- run reconciliation until the admission marker is healthy and no referenced unsanitized or unmanaged media remains;
- prove recipient read followed by immediate block/revocation returns 404 in staging;
- schedule cleanup and alert on stale leases, overdue rows, and terminal failures;
- verify the immutable container with `npm run media:sharp-smoke` (CI also runs this inside the standalone Alpine application image).

Local filesystem storage, deterministic moderation, and a successful local smoke are development evidence only; they do not prove external bucket policy, moderation calibration, scheduler delivery, or public production readiness.
