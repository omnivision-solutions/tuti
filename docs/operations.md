# Release records and recovery

## Record each image

The web and worker builds pin Node and the Infisical CLI to multi-platform image digests.
Review digest updates together. Each build accepts the full Git commit as `SOURCE_COMMIT`
and stores it in the OCI revision label. Use a clean checkout and retain the builder's
record of the commit, platform and resulting image digest. A label is a claim by the builder.
A separate build of the same commit can produce a different image.

The Docker job checks that each image uses the same Node major as CI, runs as a non-root
user and can start the CLI.
It generates an SPDX software bill of materials with Syft. On pushes to main, scheduled
runs and manual runs it also runs Grype against the same image archive. Fixable high
and critical findings fail the job. Keep any exceptions in `.grype.yaml` with a reason,
owner and review date. The `image-<app>-<commit>` artifacts on these runs retain the
inventory and its record for 30 days. A scan on main runs independently of deployment.

For a separate deployment build, have the builder pass the reviewed revision as
`SOURCE_COMMIT`. In Coolify, open **Advanced** for both the web and worker applications.
Set **Source commit availability** to **Available during build** (in older versions,
enable **Include Source Commit in Build**). Rebuild both images. A runtime-only value
leaves the revision label empty and the verification below will stop.

On the same page, turn **Inject Build Args to Dockerfile** off for both. With it on, Coolify
declares the commit in every build stage, so each commit reinstalls the dependencies and, for
the web image, sends their layer again. The Dockerfiles declare `SOURCE_COMMIT` themselves, so
the label is still set.

Check the deployed image on its Docker host. Run from the reviewed checkout with Bash,
Docker, jq and either sha256sum or shasum. Use a new directory outside the checkout
on a filesystem with room for a temporary image archive. Set `CONTAINER` to the running
container name and `RECORD` to the new private directory for this service and release.

```bash
revision=$(git rev-parse HEAD)
image=$(docker container inspect --format '{{.Image}}' "$CONTAINER")
scripts/image-evidence.sh "$image" "$revision" "$RECORD" --scan
```

Repeat for the other service. The script checks the revision, saves the immutable local
image ID once and gives each tool the same read-only archive. It removes the archive
on exit. A scan needs network access for the advisory database. Omitting `--scan` records
`not-run`. Require a successful exit and `scan.result` of `passed` for a verified release.

Keep `image.json`, `sbom.spdx.json`, the build record and deployment time together in
access-controlled storage for the rollback period. Compare the SHA-256 of the inventory
with `sbom.sha256` and the running container's image ID with `imageId`. Record the registry
digest separately if pulling an image. A local ID can differ from a registry manifest digest.
Investigate any mismatch before accepting the release. Retain the previous working images.

## Plan backups

Set a maximum acceptable data loss and recovery time. Choose a backup schedule, retention
and point-in-time recovery window that meet those targets. Assign a backup owner and alert
them on failed jobs, stale backups and failed restore drills.

- Back up PostgreSQL, including migrations and the data behind private portals. Record its
  version, extensions, role grants and the recovery point. Use continuous WAL archiving with
  base backups where a periodic dump would lose too much data.
- Keep versioned copies of uploaded objects in a separate failure domain. Record the bucket
  layout, object versions, sizes and checksums. Coordinate snapshots with database writes
  and media cleanup so every referenced object is recoverable at the chosen time.
- Preserve the matching release records, configuration, signing keys and access to backup
  decryption keys. Keep recovery material separate from the backups. Encrypt both in transit
  and at rest and restrict deletion independently of application access.

## Rehearse recovery

1. Start a timer and choose a common recovery point. Verify the backup checksums. Provision
   an isolated PostgreSQL instance with compatible extensions and a new private media bucket.
   Block outbound traffic, production job queues, mail and webhooks. Keep workers stopped.
2. Follow the provider's restore procedure. For a PostgreSQL custom-format dump, create an
   empty isolated database owned by the restore role. Before restoring, have a superuser run
   `CREATE EXTENSION vector;` there, using the same schema as the source. Database ownership
   alone cannot install pgvector. Run `pg_restore --exit-on-error --no-owner --no-acl --no-comments`
   as the restore role against that target. Skipping comments avoids changing the administrator's
   extension comments. Reapply the intended ownership, grants and any required comments before
   starting the app. A dump also leaves out the app role's own settings: unless you set `jit`
   yourself, run `ALTER ROLE <app role> IN DATABASE <database> SET jit = off;`, connected as the
   app role or one that may alter it (docs/self-hosting.md says why). Run `ANALYZE;` in the
   restored database: a dump holds no statistics, and pages can take seconds without them.
   Restore the matching object versions.
3. Compare migration history, per-project record counts, memberships, object references and
   sampled file checksums against the backup record. With `JOBS_DRIVER=inline`, set
   `AUTOPILOT_TIMER=off` before starting the matching web image to disable scheduled jobs
   during validation. Startup still applies migrations and can run backfills. Check
   `/api/health` and sign in with test accounts. Verify only authorized readers can obtain a
   private attachment link from its conversation. Check that the bucket refuses unsigned reads.
   Treat signed links as credentials. Separately, test a lasting `/api/media` link from
   an email or export. Anyone who has that link can use it while the file is ready and
   attached, even after leaving the project. Verify a fresh request returns a 302 redirect.
4. Test detachment with scheduled jobs still off. Remove all references to the test file,
   including any retained revisions. The daily `releaseMedia` sweep detaches unused files
   only when `attachedAt` is more than 24 hours old. Each save referencing the file resets
   that timestamp. To avoid waiting, backdate only the synthetic file's `attachedAt` by
   two days on the isolated copy. From the matching checkout, confirm `DATABASE_URL`
   points to the isolated database and run `pnpm --filter @tuti/worker release:media`
   once. This sweeps every project in that database. Verify `attachedAt` is now null and
   a fresh, uncached request to the lasting link returns 404. Previously issued storage
   URLs and cached redirects can still work until they expire.
5. Record the recovered timestamp, measured data loss, elapsed time, validation results and
   owner privately. Compare with both targets. Track discrepancies through a successful repeat.
   Destroy the isolated copies after the drill. A drill never changes live routing.

For a real recovery, stop writes and scheduled jobs before cutover. Reconcile work queued since
the recovery point, switch traffic only after validation and monitor the first deliveries for
duplicates. Preserve the old state until the rollback decision is closed.
