# Account deletion operations

Account deletion is a committed, two-stage workflow. The request transaction locks the member, revalidates billing state, revokes sessions, marks the account `DELETED`, removes it from discovery, erases credentials, and commits a sealed inventory of owned storage objects. From that commit onward the account cannot be used even if object storage is unavailable.

Provider checkout lookup and expiration happen before the database transaction. The transaction accepts that result only when the exact durable checkout attempt revision, provider ID, and status are unchanged. A newly reserved or completed checkout, or a managed subscription that has not ended, stops deletion safely.

An `OPEN` checkout, or a recoverable `RESERVED`/`FAILED` attempt that already has a provider session, is checked and expired through a bounded provider call. A terminal `FAILED` attempt with no provider session is safe to expire under its exact revision and cannot permanently block a privacy deletion. `COMPLETED` and `QUARANTINED` attempts remain fail-closed because they may represent paid or misattributed state; operators must reconcile them before deletion. A `RESERVED` attempt without a provider session is transient and must finish or fail through billing reconciliation before the member retries.

The cleanup worker deletes storage objects idempotently outside database transactions. Each successful removal is recorded under a fenced claim. After every inventory item is recorded as removed, a final transaction deletes the retained user row and lets database foreign keys complete relational cleanup. A provider failure records only the fixed `STORAGE_REMOVE_FAILED` code; the user remains inaccessible and the sealed inventory remains available for retry.

Run one bounded pass:

```powershell
npm run account:cleanup -- --limit=25 --object-limit=25
```

The command prints one JSON summary. An overlap exits successfully because another fenced worker owns the queue. A provider retry, interrupted pass, or remaining bounded work returns a non-zero exit code so the scheduler can retry and alert. Docker Compose exposes the same one-shot command as `account-cleanup-worker` under the opt-in `operations` profile. Production still requires an external scheduler and alerts; Compose does not claim to provide scheduling.
