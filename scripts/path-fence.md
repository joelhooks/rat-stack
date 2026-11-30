# Path fence

Rat-stack starts warning on **2026-11-30 UTC** and rejects new machine-specific paths from **2026-12-07 at 00:00 UTC**. Tracked local Muster catalogs fail from day one. Platform commands and configured hostnames only warn.

## Adoption

Copy [`scripts/path-fence.ts`](./path-fence.ts) to your repo (Node 24 and Git; no install needed). Commit `.path-fence` with your own start date on its first line (`YYYY-MM-DD` in UTC, the day you enable the check). Add one hostname per subsequent line for advisory matches, only if safe to commit. Run `node scripts/path-fence.ts --staged` before commit and `node scripts/path-fence.ts --base <base-ref>` against the proposed `HEAD` in CI, with the base and its history fetched. The first seven UTC days warn on new machine-specific paths. Unchanged lines are the baseline; moving a file counts as adding its lines at the new path. For an intentional new path, copy the tab-separated row from the failure into `.path-fence-allowlist.tsv`, replace the owner and reason placeholders, then stage it. Remove expired entries; editing a matched line or moving its file invalidates the exception. No exception can cover a tracked local Muster catalog.
