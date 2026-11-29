# Native Live attachment Bucket cutover

The Bucket is live and every production attachment is in it (checked 2026-11-29). The `content` column still exists but is empty in production.

## Storage selection

With the existing `NATIVE_LIVE_ATTACHMENT_*` Bucket configuration, uploads and new-upload completion use the existing S3 primary store. Metadata stays in Postgres, and new rows have `content = NULL`.

Downloads use the inline transfer store while a row still has `content`; otherwise they use the Bucket. No Bucket HEAD is needed to select a download store. An already-issued signed inline GET remains usable after migration clears its row's content: the inline transfer endpoint reads the Bucket copy and checks size and SHA-256. Inline PUT does not fall back to Bucket.

Retention serializes with migration on the same object key. It rechecks expiration after acquiring the lock, deletes the primary object (including any copy from an incomplete migration), deletes inline bytes where present, then removes metadata. Object-deletion failure preserves metadata for retry.

## Migration (done, code removed)

The one-off inline-to-Bucket migration ran to completion: on 2026-11-29 all 63
production rows (`bound`) had `content = NULL` (read-only count). The migration
module and its tests were removed afterwards. The `content` column and the inline
download/retention paths still exist; dropping the column is a separate schema change.

## Local verification

```sh
pnpm exec tsx --test tests/native-live-attachment-storage.test.ts tests/native-live-attachment-retention.test.ts
pnpm test:production-runtime-gate
pnpm test
pnpm typecheck
pnpm build
git diff --check
```

The optional real-Postgres regression uses `RUN_NATIVE_LIVE_ATTACHMENT_DATABASE_TEST=1` and a separately provisioned `DATABASE_URL`. It refuses non-loopback hosts and database names without a test/regression/scratch marker, creates a unique test schema, and removes it after verification. Never supply a production URL to this test.
