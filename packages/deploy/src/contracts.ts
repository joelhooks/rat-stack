import { VerdictSchema } from "@rat-stack/check-harness";
import { Schema } from "effect";

import { PlanRowsSchema, PlanRowSchema } from "./plan.js";
import { refusalFix, refusalMessage, RefusalReasonSchema } from "./refusals.js";
import { CheckoutStateSchema, CommitShaSchema } from "./source.js";

export const DeployInputSchema = Schema.Struct({
  allow: Schema.Array(PlanRowSchema),
  expectSha: Schema.optionalKey(CommitShaSchema),
  mode: Schema.Literals(["plan", "prod"]),
  ownerApproved: Schema.optionalKey(Schema.Boolean),
  profile: Schema.NonEmptyString,
  redeployRolledBack: Schema.optionalKey(Schema.Boolean),
});

export type DeployInput = typeof DeployInputSchema.Type;

export const ProviderErrorSchema = Schema.Struct({
  code: Schema.NullOr(Schema.Int),
  message: Schema.String,
  resource: Schema.NullOr(Schema.String),
});

export type ProviderError = typeof ProviderErrorSchema.Type;

export const ApplyFailureSchema = Schema.Struct({
  keys: Schema.Array(Schema.String),
  reason: RefusalReasonSchema,
});

export const ApplyReceiptSchema = Schema.Struct({
  appliedAt: Schema.optionalKey(Schema.Natural),
  contentGeneration: Schema.optionalKey(Schema.NonEmptyString),
  failure: Schema.optionalKey(ApplyFailureSchema),
  notUpdated: Schema.Array(Schema.String),
  outcome: Schema.Literals([
    "prepared",
    "applied",
    "failed",
    "partial",
    "crashed",
  ]),
  previousContentGeneration: Schema.optional(Schema.NonEmptyString),
  previousVersions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String)
  ),
  profile: Schema.optionalKey(Schema.NonEmptyString),
  providerErrors: Schema.optionalKey(Schema.Array(ProviderErrorSchema)),
  retainedOrphans: Schema.Array(Schema.String),
  updated: Schema.Array(Schema.String),
  versionReadbacks: Schema.optionalKey(Schema.Array(VerdictSchema)),
  versions: Schema.Record(Schema.String, Schema.String),
});

export type ApplyReceipt = typeof ApplyReceiptSchema.Type;

export const WorkerDriftSchema = Schema.Struct({
  liveVersion: Schema.NonEmptyString,
  resource: Schema.NonEmptyString,
  stateVersion: Schema.NonEmptyString,
  worker: Schema.NonEmptyString,
});

export type WorkerDrift = typeof WorkerDriftSchema.Type;

export const WorkerWarningSchema = Schema.Struct({
  reason: Schema.Literals([
    "worker-live-version-unread",
    "worker-has-no-deployment",
    "state-version-not-in-history",
    "rollback-target-unknown",
  ]),
  resource: Schema.NonEmptyString,
  worker: Schema.NonEmptyString,
});

export type WorkerWarning = typeof WorkerWarningSchema.Type;

export const PreparedPlanSchema = Schema.Struct({
  drift: Schema.optionalKey(Schema.Array(WorkerDriftSchema)),
  receipt: ApplyReceiptSchema,
  rows: PlanRowsSchema,
  warnings: Schema.optionalKey(Schema.Array(WorkerWarningSchema)),
});

export type PreparedPlan = typeof PreparedPlanSchema.Type;

export class DeployStepError extends Schema.TaggedError<
  DeployStepError,
  { readonly brand: unique symbol }
>()("DeployStepError", {
  keys: Schema.Array(Schema.String),
  reason: RefusalReasonSchema,
  step: Schema.Literals([
    "source",
    "preflight",
    "plan",
    "apply",
    "checks",
    "watch",
  ]),
}) {
  override get message() {
    const keys = this.keys.length === 0 ? "" : ` (${this.keys.join(", ")})`;

    return refusalMessage(this.reason, `Deploy step ${this.step}${keys}`);
  }
}

export const DeployVerdictSchema = Schema.Struct({
  checkout: Schema.optionalKey(CheckoutStateSchema),
  checks: Schema.Array(VerdictSchema),
  keys: Schema.Array(Schema.String),
  outcome: Schema.Literals([
    "planned",
    "healthy",
    "refused",
    "failed",
    "partial",
    "crashed",
    "unknown",
  ]),
  providerErrors: Schema.optionalKey(Schema.Array(ProviderErrorSchema)),
  reason: Schema.optional(Schema.String),
  receipt: Schema.optional(ApplyReceiptSchema),
  resources: Schema.optionalKey(Schema.Array(Schema.String)),
  rows: Schema.Array(PlanRowSchema),
  step: Schema.String,
  warnings: Schema.optionalKey(Schema.Array(WorkerWarningSchema)),
});

export type DeployVerdict = typeof DeployVerdictSchema.Type;

export const DeployReportSchema = Schema.Struct({
  checks: Schema.Array(
    Schema.Struct({
      check: Schema.String,
      counts: Schema.Record(Schema.String, Schema.Natural),
      outcome: Schema.String,
      reason: Schema.String,
    })
  ),
  fix: Schema.optionalKey(Schema.String).annotateKey({
    description:
      "The next step for a refused deploy. Present only when the outcome is refused for a known reason.",
  }),
  keys: Schema.Array(Schema.String),
  outcome: DeployVerdictSchema.fields.outcome,
  profile: Schema.String,
  providerErrors: Schema.optionalKey(Schema.Array(ProviderErrorSchema)),
  reason: Schema.optional(Schema.String),
  resources: Schema.optionalKey(Schema.Array(Schema.String)),
  rollbackReceipt: Schema.optionalKey(Schema.String),
  step: Schema.String,
  verdictPath: Schema.optionalKey(Schema.String).annotateKey({
    description:
      "Absolute path of the full verdict JSON. Absent when the verdict could not be written.",
  }),
  warnings: Schema.optionalKey(Schema.Array(WorkerWarningSchema)).annotateKey({
    description:
      "Workers whose live version the driver could not compare with state. Each names the Worker and why.",
  }),
});

export type DeployReport = typeof DeployReportSchema.Type;

export const deployReport = (
  profile: string,
  verdict: DeployVerdict,
  verdictPath: string | undefined
): DeployReport => {
  const report: DeployReport = {
    checks: verdict.checks.map((row) => ({
      check: row.check,
      counts: row.counts,
      outcome: row.outcome,
      reason: row.reason,
    })),
    keys: verdict.keys,
    outcome: verdict.outcome,
    profile,
    reason: verdict.reason,
    step: verdict.step,
  };

  const withProviderErrors =
    verdict.providerErrors === undefined
      ? report
      : { ...report, providerErrors: verdict.providerErrors };

  const withResources =
    verdict.resources === undefined
      ? withProviderErrors
      : { ...withProviderErrors, resources: verdict.resources };

  const withReceipt =
    verdict.receipt?.profile === undefined
      ? withResources
      : {
          ...withResources,
          rollbackReceipt: `.rat/deploy/${encodeURIComponent(verdict.receipt.profile)}/last-apply.json`,
        };

  const fix =
    verdict.outcome === "refused" ||
    verdict.outcome === "failed" ||
    verdict.outcome === "partial"
      ? refusalFix(verdict.reason)
      : undefined;

  const withFix = fix === undefined ? withReceipt : { ...withReceipt, fix };

  const withWarnings =
    verdict.warnings === undefined || verdict.warnings.length === 0
      ? withFix
      : { ...withFix, warnings: verdict.warnings };

  return verdictPath === undefined
    ? withWarnings
    : { ...withWarnings, verdictPath };
};
