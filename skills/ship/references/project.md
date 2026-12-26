# Ship rat-stack

Follow [ship](/skills/ship) for the release procedure. This reference owns rat-stack's deployment commands and recovery details.

## Commands

- `pnpm deploy:plan --profile <profile>` builds every workspace except the Website (`@rat-stack/web`), then reads and classifies the `prod` plan. The plan never builds the Website: Alchemy hashes its source and builds it only during apply, so a plan can pass while the Website build is broken.
- `pnpm deploy:prod --profile <profile> --yes` also builds the Website through Turbo before apply, so a broken Website build stops the deploy before any resource changes. A Turbo cache hit for the same inputs replays in seconds. It then applies the approved plan, runs checks, and prints the verdict once the new versions are confirmed. If a check fails, it rolls back first and prints the verdict after the rollback finishes, with no watch. Otherwise the post-deploy watch keeps running after that line; leave the process running until it prints the watch receipt.
- Every deploy command builds through `scripts/deploy-build.ts`. On a clean checkout it reuses the last build when `.rat/deploy/build-stamp.json` names the same git tree and the build outputs are unchanged since that build, so `deploy:prod` after `deploy:plan` does not build again. A dirty tree always builds and writes no stamp. The Website step in `deploy:prod` is not part of the stamp; Turbo's cache decides whether it runs. A failed build names its exit code, or the signal that killed it.
- `pnpm deploy:rollback --profile <profile> --yes` restores the prior Worker versions from the last apply receipt.
- `--receipt .rat/deploy/<profile>/last-apply.json` selects an explicit recovery receipt. Relative paths start at the repository root.
- `--allow '[{"resource":"Example","action":"create"}]'` grants one exact resource-action exception. It grants no other change.
- `--ownerApproved` records obtained owner sign-off for deletion, replacement, orphaning or unbinding. It does not obtain permission. The exact allow entry is still required.
- `--redeployRolledBack` redeploys a rolled-back commit. See [Redeploy after a rollback](#redeploy-after-a-rollback).
- `--expectSha <full sha>` names the commit you mean to ship. The driver refuses to plan or apply unless `HEAD` is that commit and the tree has no changes or untracked files. The verdict records the head it saw and the changed paths.
- Run `pnpm turbo run check test build --concurrency=1` first.
- Keep `pnpm site:smoke` until typed checks pass in production. `pnpm mischief:smoke` is an alias for one release.
- Sandbox failure checks require HTTP 422 and decode `ExecuteError` from the capability schema. Timeout requires `kind: "TimeoutExceeded"`. Network refusal requires `kind: "ExecutionFailure"` and a refused-fetch message. Failure bodies include logs, tool calls, and truncation but no result. Successful programs return HTTP 200 without a `diagnostic` field. Consumers of the old success-envelope `diagnostic` field must migrate to the typed failure response.

## Authority

`ALCHEMY_PROFILE` must match the command's named profile. Provider credentials come from that profile, never environment credentials.

Missing production inputs, unreadable plans and refused permissions stop before apply. Unknown checks do not prove health. Partial apply exits with code 4 and lists completed and incomplete resources. A step crash exits with code 5.

Only updates and no-ops pass by default. Other actions need exact `{resource, action}` entries in `--allow`.

Replacements and deletions need owner sign-off, recorded separately from the allow-list. Neither flag creates authority.

The driver refuses Alchemy state-store bootstrap during planning. Bootstrap needs separate authorization.

Rat-stack's stacks live in their own store, the Worker `alchemy-state-store-ratstack-state-store` (`apps/infra/src/state-store.ts`), not the account's shared default. `pnpm state:copy` moves allowlisted stacks between stores; the move and its rollback are in `.brain/projects/ratstack-own-state-store.svx`.

A refused plan stops before apply. The verdict's `resources` field names each resource that needs an allow entry or owner sign-off.

## Output

`deployPlan` and `deployProd` write the full verdict to `.rat/deploy/<profile>/verdict-<time>.json` and copy it to `last-verdict.json`. Stdout gets one JSON line with the outcome, step, reason, each check's counts and `verdictPath`. Read the file with `jq`.

- The watch verdict keeps only rejected probes. Counts hold the totals.
- Stored bodies escape control characters other than newline and tab as `\uXXXX` text.
- A failed deploy whose apply receipt records prior Worker versions also prints the rollback command, unless the driver already rolled it back. A first deploy has nothing to restore, so it prints no command.
- A deploy whose checks are not healthy reports `rollback`: `rolled-back`, `rollback-failed` or `not-attempted`, with `reason`, and the rollback receipt path only when that receipt was written. The outcome stays `failed` or `unknown` either way. The exit code is 2 for failed checks or 3 for held ones, and 4 when the rollback failed.
- The post-deploy watch writes `.rat/deploy/<profile>/watch-<time>.json` and copies it to `last-watch.json`. Stdout gets the same receipt as one JSON line when the watch ends: `outcome` is `passed`, `held`, `rolled-back`, `rollback-failed`, `crashed` or `interrupted`, with `reason` and `fix` for anything but `passed`.
- Only a measured failing status rolls the watch back. The watch holds (`held`, reason `post-deploy-watch-held`, `check.reason` `WatchHeld:<why>`) when it could not measure the release: transport failures, a 429, a sitemap it could not read, a route it never reached, or a window that closed before the first cycle. A hold leaves the release live; read `check` in `last-watch.json` and run `pnpm site:smoke` before deciding.
- When the automatic rollback fails, `rollback.failure` in the watch receipt and in `last-rollback.json` names the refusal reason, the Worker it stopped at and any qualification checks that did not pass. `rollbackRecorded: false` means `last-rollback.json` was not written.
- The exit code follows the watch: 0 passed, 2 rolled back, 3 held or interrupted (read `reason` to tell them apart), 4 rollback failed, 5 crashed.

The classifier reads native Alchemy plan values, including bindings and tasks. It never reads terminal formatting. Alchemy confirmations use the capability approval service. Other unattended prompts fail with a typed error.

Retention protects the physical resource only. Alchemy skips physical deletion but removes the state row. The apply receipt lists confirmed retained orphans. Retention changes appear as noops and reach persisted state only on apply.

## Scope

The local adapter applies the exact in-memory Alchemy plan it classified. The prepared receipt records the expected asset generation before apply.

- Root and agent-text probes compare live ETags with that generation. Missing ETags give unknown.
- Readiness scans run at most twice. They record source time, cache fields and outcome. Scans from before apply cannot prove health.
- Content-version mismatches retry until a bounded deadline. The exported default is 120 seconds.
- Backoff starts at one second and caps at ten seconds.
- `DEPLOY_CONTENT_VERSION_DEADLINE_MS` overrides the deadline from zero through 600000 milliseconds.
- Verdicts preserve attempts, failed attempts, duration and each response's provenance.

The apply receipt records prior Worker versions and the observed prior content generation. After upload, it reads current versions from deployment history, not optional Alchemy state version IDs. Updated Workers wait for a new single-version deployment at 100 percent. Noops can retain their current version. `DEPLOY_WORKER_VERSION_DEADLINE_MS` sets the bounded settling budget; the default is 120 seconds per Worker. Readback attempts remain in the receipt. Readback exhaustion fails qualification without relabeling completed uploads as partial. The adapter saves recovery evidence before mutation. It saves the final apply receipt afterward. Local files under `.rat/deploy/` are recovery evidence, not infrastructure state.

The ten-minute watch probes both HTML and agent Accept headers.

- It reads `/sitemap.xml` first. Every cycle probes six fixed routes and a slice of the sitemap routes. The slices cover every listed route in the first third of the watch, then repeat.
- For each non-200 response it keeps the route, status, `cf-ray`, incident ID and the first 4 KB of the body. That is enough to tell a Cloudflare error page from an app error.
- One measured failing status (any non-200 other than a 429) stops it and rolls back, even if the route recovers. So does a sitemap read cleanly with no routes in it.
- Transport failures, a 429, a sitemap it could not read, a route it never reached and a window that closed before the first cycle hold instead: no rollback, exit 3.
- The watch starts after the healthy verdict. It does not change the verdict; it writes its own receipt.
- A failed watch rolls back automatically through the same path as `pnpm deploy:rollback`, under the approval given to `deployProd`, and records the rollback receipt inside the watch receipt.
- A watch that crashes or never finishes proves nothing, so it does not roll back. An interrupted process records `interrupted` and nothing stays armed; run `pnpm site:smoke` and roll back by hand if it fails.
- A deploy with a failed check skips the watch and rolls back at once through the same path, under the same approval, before it prints the verdict. The verdict keeps the failed checks and records the rollback receipt; its `reason` is `post-deploy-checks-rolled-back` or, if any Worker did not restore and qualify, `post-deploy-checks-rollback-failed`. A rollback never turns the outcome healthy.
- Only a measured failure rolls back. A check that could not decide holds: the verdict says `post-deploy-checks-held`, nothing rolls back, and the release stays live for a decision. That covers a network error, a body cut off mid-stream, a crashed check, a 429 from our own rate limiter (`first-party-rate-limited`), and any `isitagentready.com` result short of a fresh level-5 pass, including a reported site error.
- Every first-party check retries a 5xx up to three tries within about 6 seconds before it counts as failed. A Cloudflare 1101 page, a wrong status or a malformed body is measured failed on the first answer. Each try is cut off at 15 seconds (a retry at the time left, but never less than 5 seconds), and a try that never answers holds. The four content-version checks are the exception: they use the 120-second propagation poll instead, so a 5xx or a 1101 there is retried until that deadline, and a 429 holds.
- `/api/execute` allows 6 calls a minute per IP, and the deploy checks plus rollback qualification use exactly 6. So qualification waits out a 429 once, for its `Retry-After` up to 65 seconds, then asks again; a second 429 holds.
- The rollback first checks that `last-apply.json` is this deploy's receipt (same `appliedAt`, outcome, content generation, prior content generation and prior versions). If another deploy has overwritten it, the rollback refuses with `recovery-receipt-not-this-apply` before touching Cloudflare.
- When the apply receipt has no prior Worker versions (a first deploy), or no Worker's version changed, there is nothing to restore. The verdict says `post-deploy-checks-no-rollback-point`, names which, prints no rollback command, and the failing release stays live.
- A missing prior content identity does not stop the rollback. The Workers are restored, then qualification fails with `rollback-content-generation-unavailable` and the deploy exits 4.
- Rollback qualification runs every first-party check but not the third-party readiness scan, which would only repeat a cached result seconds after the deploy's own scan.

Rollback needs explicit capability approval. `--yes` on `deployProd` also approves the automatic rollback after failed checks or a failed watch. Missing, malformed or oversized receipts refuse before mutation. The selected profile must match the receipt. Each restored Worker must read back at its target version. Already restored versions cause no write. Separate rollback receipts preserve progress without replacing the source apply receipt. Missing prior content identity fails health qualification after the Workers are restored.

No remote runner, canary, traffic split or release queue is implemented. Keep production smoke checks until the typed checks qualify the deployment.

## Redeploy after a rollback

A rollback restores the prior Worker versions in Cloudflare. It does not touch Alchemy state, which still records the rolled-back commit's versions. Retrying the same commit then plans every Worker as a no-op and uploads nothing, so the old code stays live.

The plan step catches this. For every no-op Worker it reads the first page of Cloudflare's deployment history (the newest 10) and the last apply receipt, `.rat/deploy/<profile>/last-apply.json`. The receipt counts as evidence only when it was written from the commit pinned with `--expectSha` and for this build's content generation; a receipt from another commit or build proves nothing. The version the Worker should serve is the one Alchemy state records. When state records no version ID, it is the version a corroborating receipt recorded for that Worker; without one, the plan warns `worker-expected-version-unknown`. The driver then sorts each Worker into one of these cases:

- **In sync:** the live version is the one it should serve. Nothing to do.
- **Rolled back by the driver:** the newest deployment carries the driver's `approved driver rollback` message, its version is the rollback point the receipt recorded, and the receipt recorded the version it should serve. Only this proof counts; the driver never infers a rollback from the order of the history. Without `--redeployRolledBack` the deploy refuses before apply with `worker-live-version-differs-from-state`, and the verdict's `resources` lists the affected Workers. The refusal stands even when the receipt does not corroborate, because refusing is safe; the redeploy itself needs a corroborating receipt, and without one the Worker warns as unproven instead. Accepted limit: a hand rollback that copies the driver's message and lands on exactly the recorded rollback point is indistinguishable from the driver's own, so it qualifies. A copied message on any other version does not.
- **Out of band:** the newest deployment is not the driver's, and the live version first appears on the page after the version it should serve, such as a dashboard or wrangler hotfix. The deploy refuses with `worker-live-version-out-of-band`, with or without the flag, because a redeploy would overwrite the hotfix.
- **Split:** traffic is divided between versions, or the newest deployment is below 100 percent. The plan refuses with `previous-live-version-not-single-deployment`, since neither the drift check nor a rollback point can name one version. A Worker this deploy changes that has no deployment at all refuses the same way.
- **Unproven:** anything else, such as a rollback made by hand in the dashboard or history that has scrolled off the first page. The plan warns with `worker-drift-unproven`, or `worker-expected-version-unknown` when neither state nor the receipt names a version, and continues. `--redeployRolledBack` never touches an unproven Worker: the report lists it with a fix that says to reconcile it by hand.

`deploy:plan` refuses exactly as `deploy:prod` would, so always plan first. A refused plan still carries its warnings.

To ship the commit again:

1. Read `.rat/deploy/<profile>/last-watch.json`, or `last-verdict.json` when the checks failed. Confirm the watch outcome or the verdict's `rollback.outcome` is `rolled-back` for this commit and that the failure was transient, not the commit's own fault. `--redeployRolledBack` only redeploys this same commit. When the commit caused the failure, ship a fix commit through the normal `pnpm deploy:plan` and `pnpm deploy:prod` instead, and read the next paragraph about Workers the fix leaves untouched.
2. Rule out a hotfix. If anyone deployed by hand since the rollback, the plan refuses as out of band or warns as unproven: land the hotfix as a commit, or confirm it can go and restore the right version in Cloudflare by hand.
3. Check out the same commit and keep the tree clean.
4. Run `pnpm deploy:plan --profile <profile> --expectSha <full sha> --redeployRolledBack`. It plans, and the verdict's `resources` lists the Workers it will redeploy. The flag requires `--expectSha`; without it the deploy refuses with `redeploy-requires-expect-sha`.
5. Run `pnpm deploy:prod --profile <profile> --expectSha <full sha> --redeployRolledBack --yes`.

Apply records the live, rolled-back versions as the rollback point, runs the Alchemy plan, and then deploys the version state records for each listed Worker. The redeploy uploads nothing for those Workers; any Worker the commit changes still uploads as usual. A no-op plan means the redeployed versions were built from the same inputs as this checkout. If Cloudflare refuses a restore, apply stops with `state-version-redeploy-refused`. If a Worker does not read back at its state version before the deadline, apply stops with `state-version-redeploy-unconfirmed`. Either way the receipt is `partial` when some Workers already moved: `updated` names them and `failure.keys` names the Worker that failed. The receipt also records `targetVersions`, including when the Alchemy apply itself fails (then it adds the version of each changed Worker that landed), so after `pnpm deploy:rollback` the same `--redeployRolledBack` retry can still prove the rollback. The driver writes the `prepared` receipt only after the plan's replacement policies and the readback deadline validate, so a refused apply never overwrites the last good receipt. A Worker that already serves its state version counts as done without a write. Checks and the post-deploy watch then run as usual, and a failed check or a failed watch rolls back again.

A later commit clears the gap only for the Workers it changes. For a rolled-back Worker it leaves untouched, the receipt was written from the rolled-back commit, so it does not corroborate the later one:

- When Alchemy state records the Worker's version ID, a normal plan refuses with `worker-live-version-differs-from-state`. Never pass `--redeployRolledBack` on a later commit: an uncorroborated receipt turns that refusal into a `worker-drift-unproven` warning, and the deploy ships while the Worker stays rolled back.
- When state records no version ID, nothing names the version the Worker should serve, so the plan only warns `worker-expected-version-unknown` and does not refuse.

Either way, read the plan's warnings and bring each untouched rolled-back Worker back before applying: redeploy the rolled-back commit as above when its failure was transient, or reconcile it by hand as for an unproven Worker.

Recovery needs the `last-apply.json` from the host that ran the failed deploy, under `.rat/deploy/<profile>/` in that checkout. For autoship that is Sloat's checkout. From any other host the receipt is missing or does not corroborate, so the plan still refuses a provable rollback but `--redeployRolledBack` leaves those Workers alone. Either run the recovery on the host that deployed, or copy that host's `last-apply.json` into the same path in a checkout of the same commit, then plan as above. Never hand-write a receipt.

Reads fail closed only where they matter. A Worker this deploy changes or redeploys must have readable deployment history, or the plan refuses with `worker-live-version-read-refused`. An unreadable state row refuses with `worker-state-read-refused`. For an untouched no-op Worker the plan instead warns: `worker-live-version-unread` or `worker-has-no-deployment`. After apply, only the Workers this deploy changed or redeployed must read back at their new version. An untouched Worker keeps its rollback-point version in the receipt's `versions`, is listed in `untouched`, and is not polled again. Read the warnings before you ship; each names a Worker the drift check could not prove.

Alchemy's own `force` plan option is not used. It re-runs every Action and updates every resource in the stack. The driver never edits the state store by hand.

## Read failed script uploads

If apply fails after "uploading script", read `providerErrors` in the apply receipt and verdict. The compact command report includes them too.

Each entry contains `resource`, `code` and a redacted `message`. A missing code is `null`, not the HTTP status. Missing resource metadata also stays `null`. Do not infer a provider cause from missing evidence.

The driver preserves completed resources and stops before health checks after failed apply. It excludes request headers, request bodies and unrelated response fields. Recognized credentials and private identifiers are redacted. These rules cannot identify every secret written as ordinary prose. Review messages before sharing them.

Run `pnpm --filter @rat-stack/deploy exec vitest run test/provider-failure.model.test.ts test/provider-evidence.test.ts` to check the failing-provider seam. This local proof does not reproduce a production upload error or change provider retries.

## Read escaped Worker crashes

A Cloudflare 1101 without an incident id can escape Mischief's request handler. Read the private crash archive before assigning a cause. Do not enable invocation logs or print raw trace events.

The production plan should create `MischiefCrashTail` and its retained `MischiefCrashBucket`. Mischief receives an in-place `tailConsumers` update. No Basin catalog, stream, pipeline, or additional application secret is required. The tail Worker has no public endpoint and disables its own observability. The archive runs independently of request analytics.

1. Verify Mischief's deployed `tailConsumers` names `MischiefCrashTail`'s physical Worker name.
2. Obtain the crash bucket's physical name from the plan.
3. Follow [Analytics: Read crashes without a dashboard](/systems/analytics#read-crashes-without-a-dashboard).
4. List one UTC day with at most 20 keys per page, using an R2 read-only S3 profile.
5. Fetch an exact object key. Compare its event time, route path, and script version with the failed probe.
6. Use the stack locations to investigate that version. Fix the observed cause in a separate packet.

Records keep sanitized diagnostic phrases rather than arbitrary exception text. Unknown messages and custom error names are redacted. Headers, cookies, IPs, query strings, request bodies, and console logs are excluded. Delivery is best effort; an empty listing does not establish health. Missing time, version, or route stays `null`. Replayed deliveries can create duplicate objects.

Before shipping, run the full gate and `pnpm --filter @rat-stack/crash exec vitest run test/crash.test.ts`. A local passing property does not establish Cloudflare delivery. After shipping, require an actual stored failed trace before claiming the archive works. Do not add a public crash trigger to obtain that proof.

To disable crash capture, remove Mischief's tail-consumer attachment through an approved Alchemy update. Verify the deployed attachment is empty. Do not assume a code-version rollback restores script settings. Keep the retained bucket and its objects for investigation. Deleting or orphaning archive resources requires the normal plan review and owner approval.

## Local inputs

The three root deployment commands use `APP_ENV=production` with varlock. Put private application resolvers in gitignored `.env.production.local`. Keep each key declared in `.env.schema`. Verdicts record key names only.

- The root `.env.schema` imports `apps/site/.env.schema`. Varlock types and validates the Worker's keys before planning.
- The import omits the keys the root declares itself. Those keys keep the root's production requirements.
- Imported defaults reach the deploy environment. They match the Worker's code defaults.

Varlock 1.24.0 supports `KEY=exec("command that returns the value")`. A local resolver can lease an application secret without shell exports. Keep machine-specific secret names and resolver commands out of public docs and checked-in files.

```text title=".env.production.local"
ALCHEMY_PROFILE=my-profile
EXAMPLE_API_KEY=exec(`my-secret-cli read example_api_key`)
```

- `exec()` runs the command in a shell. It removes one trailing newline from the output.
- A failed command stops before planning.
- Each deploy command resolves the values again. No wrapper script exports them.
- `varlock run` masks sensitive values in the command's output. Provider credentials still come only from the named Alchemy profile. Do not resolve provider credentials into environment variables.

Use `APP_ENV=production pnpm exec varlock load --agent` to validate local resolution without printing sensitive values. Then use the root deployment command. Missing production inputs stop before planning.
