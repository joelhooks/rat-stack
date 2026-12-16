import { Schema } from "effect";

export const RefusalReasonSchema = Schema.Literals([
  "alchemy-plan-refused",
  "build-and-profile-not-pinned",
  "built-content-manifest-unavailable-run-full-build",
  "checkout-has-uncommitted-changes",
  "checkout-head-does-not-match-expected-sha",
  "checkout-state-unreadable",
  "content-version-not-pinned",
  "content-version-retry-input-invalid",
  "credential-preflight-did-not-complete",
  "environment-must-not-override-profile",
  "explicit-resource-action-approval-required",
  "invalid-deploy-input",
  "invalid-or-duplicate-plan-row",
  "live-version-readback-refused",
  "missing-required-production-inputs",
  "no-approved-plan",
  "no-required-production-inputs-declared",
  "owner-sign-off-required",
  "plan-not-approved",
  "post-deploy-checks-held",
  "post-deploy-checks-no-rollback-point",
  "post-deploy-checks-rollback-failed",
  "post-deploy-checks-rolled-back",
  "post-deploy-watch-crashed",
  "post-deploy-watch-failed",
  "post-deploy-watch-held",
  "post-deploy-watch-interrupted",
  "post-deploy-watch-rollback-failed",
  "previous-live-version-not-single-deployment",
  "previous-live-version-readback-invalid",
  "previous-live-version-readback-refused",
  "previous-version-readback-invalid",
  "previous-version-readback-refused",
  "profile-credential-unavailable",
  "profile-does-not-match-deploy-input",
  "profile-input-invalid",
  "profile-input-mismatch",
  "profile-not-pinned",
  "receipt-encoding-refused",
  "receipt-write-refused",
  "recovery-receipt-not-this-apply",
  "recovery-receipt-profile-or-targets-invalid",
  "recovery-receipt-too-large",
  "recovery-receipt-unavailable-or-invalid",
  "redeploy-requires-expect-sha",
  "rollback-qualification-failed",
  "rollback-qualification-unsettled",
  "redirect-phase-ruleset-list-refused",
  "replacement-removal-policy-invalid",
  "required-production-inputs-invalid",
  "state-store-mutation-refused",
  "state-version-redeploy-refused",
  "state-version-redeploy-unconfirmed",
  "verdict-encoding-refused",
  "version-readback-refused",
  "worker-deployment-read-refused",
  "worker-live-version-differs-from-state",
  "worker-live-version-out-of-band",
  "worker-live-version-read-refused",
  "worker-readback-name-duplicate",
  "worker-readback-name-invalid",
  "worker-rollback-refused",
  "worker-rollback-unconfirmed",
  "worker-scripts-list-refused",
  "worker-state-read-refused",
  "worker-version-deadline-invalid",
  "zone-read-refused",
]);

export type RefusalReason = typeof RefusalReasonSchema.Type;

export interface RefusalGuide {
  readonly fix: string;
  readonly why: string;
}

const cloudflareRead =
  "the profile's Cloudflare token can read that API, then rerun `pnpm deploy:plan --profile <profile>`.";

const guides: Record<RefusalReason, RefusalGuide> = {
  "alchemy-plan-refused": {
    fix: "rerun `pnpm deploy:plan --profile <profile>` and read the Alchemy error above the verdict.",
    why: "Alchemy could not produce a plan, so nothing can be classified or applied.",
  },
  "build-and-profile-not-pinned": {
    fix: "run `pnpm deploy:prod --profile <profile> --yes`, which builds, preflights, and plans in one run.",
    why: "Apply runs only against the build and profile that preflight pinned in the same run.",
  },
  "built-content-manifest-unavailable-run-full-build": {
    fix: "run `pnpm turbo run build --concurrency=1`, then rerun the deploy command.",
    why: "Preflight pins the content generation from the built manifest, and there is none.",
  },
  "checkout-has-uncommitted-changes": {
    fix: "commit or stash every change and untracked file, then rerun with `--expectSha <full sha>`.",
    why: "A dirty tree ships code that no commit records.",
  },
  "checkout-head-does-not-match-expected-sha": {
    fix: "check out the commit you meant to ship, or pass its full sha as `--expectSha`.",
    why: "The driver ships only the commit you named.",
  },
  "checkout-state-unreadable": {
    fix: "run `git status --porcelain` in the checkout and fix whatever stops it, then rerun.",
    why: "The driver cannot prove which commit it would ship.",
  },
  "content-version-not-pinned": {
    fix: "run `pnpm deploy:prod --profile <profile> --yes` from the start, so apply records the generation.",
    why: "The checks compare live content with the generation the apply receipt pinned, and it has none.",
  },
  "content-version-retry-input-invalid": {
    fix: "set `DEPLOY_CONTENT_VERSION_DEADLINE_MS` to an integer from 0 through 600000, or unset it.",
    why: "The content-version checks need a bounded retry deadline.",
  },
  "credential-preflight-did-not-complete": {
    fix: "run `pnpm alchemy profile show` to confirm the profile and its Cloudflare account, then rerun `pnpm deploy:plan --profile <profile>`.",
    why: "Preflight could not load the profile's credential and check its permissions.",
  },
  "environment-must-not-override-profile": {
    fix: "unset the listed variable from the environment and `.env.production.local`; provider credentials come only from `--profile`.",
    why: "An environment credential would deploy as someone other than the named profile.",
  },
  "explicit-resource-action-approval-required": {
    fix: 'review each listed resource, then pass `--allow \'[{"resource":"<fqn>","action":"<action>"}]\'` for each one you approve.',
    why: "Only updates and no-ops pass by default.",
  },
  "invalid-deploy-input": {
    fix: "correct the listed keys in `.env.production.local` to match `.env.schema`, then run `APP_ENV=production pnpm exec varlock load --agent`.",
    why: "A malformed production input would deploy a broken Worker.",
  },
  "invalid-or-duplicate-plan-row": {
    fix: "rerun `pnpm deploy:plan --profile <profile>`; if it repeats, report the plan rows in the verdict as a driver bug.",
    why: "The classifier cannot approve a plan it cannot read.",
  },
  "live-version-readback-refused": {
    fix: "confirm the profile's token can read Worker deployments, then rerun `pnpm deploy:prod --profile <profile> --yes`.",
    why: "The driver cannot prove the new Worker version went live.",
  },
  "missing-required-production-inputs": {
    fix: "set each listed key in `.env.production.local`, then run `APP_ENV=production pnpm exec varlock load --agent`.",
    why: "A Worker missing required inputs fails in production.",
  },
  "no-approved-plan": {
    fix: "run `pnpm deploy:prod --profile <profile> --yes`, which plans and applies in one run.",
    why: "Apply runs only the plan classified earlier in the same run.",
  },
  "no-required-production-inputs-declared": {
    fix: "declare the Worker's required keys with `@required` in `.env.schema`, then rerun.",
    why: "Without declared inputs the driver cannot prove production is configured.",
  },
  "owner-sign-off-required": {
    fix: "get owner sign-off for the listed deletions or replacements, then pass `--ownerApproved` with the exact `--allow` entries.",
    why: "Deleting, replacing, orphaning, or unbinding a resource can lose data.",
  },
  "plan-not-approved": {
    fix: "read the verdict's `resources`, then rerun with the matching `--allow` entries or `--ownerApproved`.",
    why: "The plan holds actions the allow-list does not cover.",
  },
  "post-deploy-checks-held": {
    fix: "read `checks` in the verdict and run `pnpm site:smoke`; if it fails, run `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "No check failed, but at least one could not decide (a hold, such as a network error, a 429 from the rate limiter or a stale third-party scan). A hold is not a measured failure, so the driver did not roll back and the release is live.",
  },
  "post-deploy-checks-no-rollback-point": {
    fix: "read `checks` in the verdict, fix forward, and ship the fix with `pnpm deploy:plan --profile <profile> --expectSha <fix sha>` and then `pnpm deploy:prod --profile <profile> --expectSha <fix sha> --yes`.",
    why: "The checks failed, but the apply receipt records no prior Worker versions (a first deploy) or no Worker version changed, so there was nothing to restore. The failing release is still live.",
  },
  "post-deploy-checks-rollback-failed": {
    fix: "run `pnpm deploy:rollback --profile <profile> --yes`, then read `.rat/deploy/<profile>/last-rollback.json`.",
    why: "The checks failed after apply and the automatic rollback did not restore and qualify every prior version, so live traffic may be mixed.",
  },
  "post-deploy-checks-rolled-back": {
    fix: "read `checks` in the verdict. If the commit caused the failure, ship a fix commit through the normal `pnpm deploy:plan --profile <profile> --expectSha <fix sha>` and `pnpm deploy:prod`, and read the plan's warnings first: a rolled-back Worker the fix leaves alone refuses with `worker-live-version-differs-from-state` only when state records its version ID, and otherwise warns `worker-expected-version-unknown`. Never pass `--redeployRolledBack` on the fix commit, because it turns that refusal into a warning and ships with the Worker still rolled back. Use it only to redeploy this same commit after a transient failure, as in Redeploy after a rollback in `skills/ship/references/project.md`.",
    why: "The checks failed after apply, so the driver restored the prior Worker versions under the deploy's approval. The release did not ship.",
  },
  "post-deploy-watch-crashed": {
    fix: "run `pnpm site:smoke`; if it fails, run `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "The watch stopped on a defect after the healthy verdict, so it proves nothing and the driver does not roll back without evidence.",
  },
  "post-deploy-watch-failed": {
    fix: "read `check` in `.rat/deploy/<profile>/last-watch.json`, fix the failing route, then rerun `pnpm deploy:prod --profile <profile> --yes`.",
    why: "The watch saw a failing route after the healthy verdict, so the driver restored the prior Worker versions.",
  },
  "post-deploy-watch-held": {
    fix: "read `check` in `.rat/deploy/<profile>/last-watch.json` and run `pnpm site:smoke` from another network; if it fails, run `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "The watch could not measure the release: requests failed in transport (status 0: no answer, a reset or a timeout), the site rate-limited the watch (429), the sitemap could not be read, or the watch ran out of time before it reached every route. No route answered with a failing status, so the driver did not roll back and the release is live.",
  },
  "post-deploy-watch-interrupted": {
    fix: "run `pnpm site:smoke`; if it fails, run `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "The process stopped before the watch finished, so nothing rolls back a bad deploy any more.",
  },
  "post-deploy-watch-rollback-failed": {
    fix: "run `pnpm deploy:rollback --profile <profile> --yes`, then read `.rat/deploy/<profile>/last-rollback.json`.",
    why: "The watch failed after the healthy verdict and the automatic rollback did not restore every prior version.",
  },
  "previous-live-version-not-single-deployment": {
    fix: "finish or roll back the split deployment in Cloudflare so one version serves 100 percent, then rerun `pnpm deploy:plan --profile <profile> --expectSha <full sha>` and, if it plans, `pnpm deploy:prod`.",
    why: "Rollback needs one prior version to restore, and traffic is split or the Worker has no deployment.",
  },
  "previous-live-version-readback-invalid": {
    fix: "rerun `pnpm deploy:prod --profile <profile> --yes`; if it repeats, report the Cloudflare response in the verdict.",
    why: "Cloudflare returned a deployment list the driver cannot read, so there is no rollback point.",
  },
  "previous-live-version-readback-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "Without the live version there is no rollback point.",
  },
  "previous-version-readback-invalid": {
    fix: "rerun `pnpm deploy:prod --profile <profile> --yes`; if it repeats, report the Cloudflare response in the verdict.",
    why: "Cloudflare returned a version list the driver cannot read, so there is no rollback point.",
  },
  "previous-version-readback-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "Without the prior version there is no rollback point.",
  },
  "profile-credential-unavailable": {
    fix: "refresh the profile with `pnpm alchemy profile refresh`, check it with `pnpm alchemy profile show`, then rerun.",
    why: "Every provider call runs on the named profile's credential.",
  },
  "profile-does-not-match-deploy-input": {
    fix: "set `ALCHEMY_PROFILE` in `.env.production.local` to the profile you pass with `--profile`.",
    why: "The deploy must run as exactly one named profile.",
  },
  "profile-input-invalid": {
    fix: "pass an existing profile name with `--profile <profile>`, and check it with `pnpm alchemy profile list`.",
    why: "The driver cannot load an unnamed or malformed profile.",
  },
  "profile-input-mismatch": {
    fix: "pass the same profile with `--profile` that the recovery receipt or `ALCHEMY_PROFILE` names.",
    why: "Recovery must run as the profile that deployed.",
  },
  "profile-not-pinned": {
    fix: "run `pnpm deploy:prod --profile <profile> --yes` from the start, so preflight pins the profile.",
    why: "The checks run on the profile preflight pinned, and there is none.",
  },
  "receipt-encoding-refused": {
    fix: "rerun the deploy; if it repeats, report the verdict, because the receipt no longer matches `ApplyReceiptSchema`.",
    why: "An unencodable receipt cannot be saved as recovery evidence.",
  },
  "receipt-write-refused": {
    fix: "make `.rat/deploy/<profile>/` writable and check free disk space, then rerun.",
    why: "The driver saves recovery evidence before it changes anything.",
  },
  "recovery-receipt-not-this-apply": {
    fix: "run `pnpm site:smoke` and compare the live Worker versions in Cloudflare with `.rat/deploy/<profile>/last-apply.json`; roll back by hand with `pnpm deploy:rollback --profile <profile> --yes` only once that receipt is the release you want to undo.",
    why: "The last apply receipt on disk was not written by this deploy, probably because another deploy started since. Restoring from it could restore the wrong versions, so the driver touched nothing.",
  },
  "recovery-receipt-profile-or-targets-invalid": {
    fix: "pass the receipt that matches `--profile`, for example `--receipt .rat/deploy/<profile>/last-apply.json`.",
    why: "Rollback restores only what the selected profile deployed.",
  },
  "recovery-receipt-too-large": {
    fix: "pass the apply receipt the driver wrote, `--receipt .rat/deploy/<profile>/last-apply.json`, not another file.",
    why: "An oversized receipt is not one the driver wrote.",
  },
  "recovery-receipt-unavailable-or-invalid": {
    fix: "pass an apply receipt the driver wrote with `--receipt .rat/deploy/<profile>/last-apply.json`.",
    why: "Rollback needs the prior versions that receipt records.",
  },
  "rollback-qualification-failed": {
    fix: "read `failure.checks` and `checks` in `.rat/deploy/<profile>/last-rollback.json`, then rerun `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "The prior versions were restored, but a check after the restore failed, so the restored release is not proven healthy.",
  },
  "rollback-qualification-unsettled": {
    fix: "read `failure.checks` in `.rat/deploy/<profile>/last-rollback.json` and run `pnpm site:smoke`; if it fails, rerun `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "The prior versions were restored, but at least one check after the restore could not decide, so the restored release is not proven healthy.",
  },
  "redeploy-requires-expect-sha": {
    fix: "rerun with `--expectSha <full sha>` naming the commit whose plan you reviewed, for example `pnpm deploy:plan --profile <profile> --expectSha <full sha> --redeployRolledBack`.",
    why: "Redeploying state versions changes live traffic, and only a named commit on a clean tree proves which code that is.",
  },
  "redirect-phase-ruleset-list-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "The plan cannot check redirect rules it cannot list.",
  },
  "replacement-removal-policy-invalid": {
    fix: "give the replaced resource a `RemovalPolicy` of `retain` or `destroy` in `apps/infra`, then rerun `pnpm deploy:plan --profile <profile>`.",
    why: "Apply must know whether a replacement keeps or destroys the old resource.",
  },
  "required-production-inputs-invalid": {
    fix: "fix the required keys in `.env.schema` and `.env.production.local`, then run `APP_ENV=production pnpm exec varlock load --agent`.",
    why: "The driver could not read the declared production inputs.",
  },
  "state-store-mutation-refused": {
    fix: "bootstrap or upgrade the state store separately with authorization, using `pnpm alchemy state bootstrap`, then rerun the plan.",
    why: "Planning never provisions or upgrades the Alchemy state store.",
  },
  "state-version-redeploy-refused": {
    fix: "confirm the profile's token can edit Workers, then rerun `pnpm deploy:prod --profile <profile> --expectSha <full sha> --redeployRolledBack --yes`.",
    why: "Cloudflare refused to deploy the version Alchemy state records for a Worker.",
  },
  "state-version-redeploy-unconfirmed": {
    fix: "run `pnpm deploy:rollback --profile <profile> --yes` to restore the prior versions, then rerun `pnpm deploy:prod --profile <profile> --expectSha <full sha> --redeployRolledBack --yes`.",
    why: "Cloudflare did not report the state version live at 100 percent after the redeploy.",
  },
  "verdict-encoding-refused": {
    fix: "rerun the deploy; if it repeats, report the stdout line, because the verdict no longer matches `DeployVerdictSchema`.",
    why: "An unencodable verdict cannot be saved for review.",
  },
  "version-readback-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "The driver cannot prove the uploaded Worker version.",
  },
  "worker-deployment-read-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "The driver needs the Worker's deployment history to plan, record a rollback point, redeploy or roll back.",
  },
  "worker-live-version-differs-from-state": {
    fix: "read `.rat/deploy/<profile>/last-watch.json`, or `last-verdict.json` when post-apply checks failed, to confirm the rollback was transient, then run `pnpm deploy:plan --profile <profile> --expectSha <full sha> --redeployRolledBack` and, if it plans, `pnpm deploy:prod --profile <profile> --expectSha <full sha> --redeployRolledBack --yes`.",
    why: "A listed Worker serves an older version than the one Alchemy state records, which is what a rollback leaves, so a no-op plan would leave the old code live and fail the content checks.",
  },
  "worker-live-version-out-of-band": {
    fix: "reconcile each listed Worker by hand: land its hotfix as a commit, or confirm the hotfix can go and restore the state version in Cloudflare, then rerun `pnpm deploy:plan --profile <profile> --expectSha <full sha>`.",
    why: "A listed Worker serves a version deployed after the one Alchemy state records, such as a dashboard or wrangler hotfix, and redeploying state would overwrite it.",
  },
  "worker-live-version-read-refused": {
    fix: "confirm the profile's token can read Worker deployments, then rerun `pnpm deploy:plan --profile <profile> --expectSha <full sha>`.",
    why: "The plan could not read the deployment history of a Worker this deploy would change or redeploy, so it cannot record a rollback point or check for drift.",
  },
  "worker-readback-name-duplicate": {
    fix: "give each Worker in `apps/infra/alchemy.run.ts` a unique physical name, then rerun.",
    why: "Version readback maps each Worker name to one resource.",
  },
  "worker-readback-name-invalid": {
    fix: "rerun `pnpm deploy:plan --profile <profile>`; if it repeats, report the Worker resources in the verdict.",
    why: "The driver cannot read back a Worker whose name it cannot resolve.",
  },
  "worker-rollback-refused": {
    fix: "confirm the profile's token can edit Workers, then rerun `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "Cloudflare refused to restore the prior Worker version.",
  },
  "worker-rollback-unconfirmed": {
    fix: "read `failure` in `.rat/deploy/<profile>/last-rollback.json`, then rerun `pnpm deploy:rollback --profile <profile> --yes`.",
    why: "Cloudflare accepted the restore, but the Worker's live deployment did not read back as the prior version.",
  },
  "worker-scripts-list-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "The plan cannot compare Workers it cannot list.",
  },
  "worker-state-read-refused": {
    fix: "check that the profile can reach the stack's state store in `apps/infra/src/state-store.ts`, then rerun `pnpm deploy:plan --profile <profile>`.",
    why: "The plan could not read a Worker's row in the Alchemy state store, so it cannot compare state with the live version.",
  },
  "worker-version-deadline-invalid": {
    fix: "set `DEPLOY_WORKER_VERSION_DEADLINE_MS` to an integer from 0 through 600000, or unset it.",
    why: "Version readback needs a bounded settling budget.",
  },
  "zone-read-refused": {
    fix: `confirm ${cloudflareRead}`,
    why: "The plan cannot check routes on a zone it cannot read.",
  },
};

export const refusalGuide = (reason: RefusalReason): RefusalGuide =>
  guides[reason];

export const refusalMessage = (reason: RefusalReason, subject: string) =>
  `${subject} refused: ${reason}. ${guides[reason].why} Fix: ${guides[reason].fix}`;

export const isRefusalReason = Schema.is(RefusalReasonSchema);

export const WorkerWarningReasonSchema = Schema.Literals([
  "worker-live-version-unread",
  "worker-has-no-deployment",
  "worker-drift-unproven",
  "worker-expected-version-unknown",
]);

export type WorkerWarningReason = typeof WorkerWarningReasonSchema.Type;

const reconcileByHand =
  "`--redeployRolledBack` leaves this Worker alone. Compare its live version in the Cloudflare dashboard with `.rat/deploy/<profile>/last-apply.json`, restore the right version by hand if it is wrong, then rerun `pnpm deploy:plan --profile <profile> --expectSha <full sha>`.";

const warningFixes: Record<WorkerWarningReason, string> = {
  "worker-drift-unproven": `The live version differs from the version the driver last deployed, and no driver rollback explains it. ${reconcileByHand}`,
  "worker-expected-version-unknown": `Alchemy state records no version for this Worker, and no apply receipt from this commit and build does either. ${reconcileByHand}`,
  "worker-has-no-deployment": `Cloudflare lists no deployment for this Worker. ${reconcileByHand}`,
  "worker-live-version-unread": `The driver could not read this Worker's deployments while planning or recording the rollback point; this deploy does not change it. ${reconcileByHand}`,
};

export const warningFix = (reason: WorkerWarningReason) => warningFixes[reason];

export const refusalFix = (reason: string | undefined) =>
  reason !== undefined && isRefusalReason(reason)
    ? guides[reason].fix
    : undefined;
