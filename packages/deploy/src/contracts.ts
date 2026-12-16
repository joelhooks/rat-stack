import { VerdictSchema } from "@rat-stack/check-harness";
import { Schema } from "effect";

import { PlanRowsSchema, PlanRowSchema } from "./plan.js";
import { ProfileNameSchema, profileFolder } from "./profile-name.js";
import {
  refusalFix,
  refusalMessage,
  RefusalReasonSchema,
  warningFix,
  WorkerWarningReasonSchema,
} from "./refusals.js";
import { CheckoutStateSchema, CommitShaSchema } from "./source.js";

export const DeployInputSchema = Schema.Struct({
  allow: Schema.Array(PlanRowSchema),
  expectSha: Schema.optionalKey(CommitShaSchema),
  mode: Schema.Literals(["plan", "prod"]),
  ownerApproved: Schema.optionalKey(Schema.Boolean),
  profile: ProfileNameSchema,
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

export const WorkerWarningSchema = Schema.Struct({
  reason: WorkerWarningReasonSchema,
  resource: Schema.NonEmptyString,
  worker: Schema.NonEmptyString,
});

export type WorkerWarning = typeof WorkerWarningSchema.Type;

export const ApplyReceiptSchema = Schema.Struct({
  appliedAt: Schema.optionalKey(Schema.Natural),
  commitSha: Schema.optionalKey(Schema.NonEmptyString).annotateKey({
    description:
      "The checkout commit this apply ran from. Receipt evidence counts only when it equals the pinned `--expectSha`.",
  }),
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
  profile: Schema.optionalKey(ProfileNameSchema),
  providerErrors: Schema.optionalKey(Schema.Array(ProviderErrorSchema)),
  retainedOrphans: Schema.Array(Schema.String),
  targetVersions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String)
  ).annotateKey({
    description:
      "Versions this apply meant to leave live, known before it ran: untouched Workers at their rollback-point version and redeployed Workers at their state version.",
  }),
  untouched: Schema.optionalKey(Schema.Array(Schema.String)).annotateKey({
    description:
      "Workers this apply neither changed nor redeployed. Their versions come from the rollback point and are not read back again.",
  }),
  updated: Schema.Array(Schema.String),
  versionReadbacks: Schema.optionalKey(Schema.Array(VerdictSchema)),
  versions: Schema.Record(Schema.String, Schema.String),
  warnings: Schema.optionalKey(Schema.Array(WorkerWarningSchema)),
});

export type ApplyReceipt = typeof ApplyReceiptSchema.Type;

export const RollbackInputSchema = Schema.Struct({
  profile: ProfileNameSchema,
  receipt: Schema.optionalKey(Schema.NonEmptyString),
});

export type RollbackInput = typeof RollbackInputSchema.Type;

export const RollbackSourceSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  profile: ProfileNameSchema,
  receipt: ApplyReceiptSchema,
});

export type RollbackSource = typeof RollbackSourceSchema.Type;

export const RollbackFailureSchema = Schema.Struct({
  checks: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  reason: RefusalReasonSchema,
  worker: Schema.optionalKey(Schema.NonEmptyString),
});

export type RollbackFailure = typeof RollbackFailureSchema.Type;

export const RollbackReceiptSchema = Schema.Struct({
  checks: Schema.Array(VerdictSchema),
  completed: Schema.Array(Schema.NonEmptyString),
  failure: Schema.optionalKey(RollbackFailureSchema).annotateKey({
    description:
      "Why the rollback stopped: the refusal reason, the Worker when one failed, and the qualification checks that did not pass.",
  }),
  observedAt: Schema.Natural,
  operation: Schema.Literal("rollback"),
  outcome: Schema.Literals([
    "restoring",
    "restored",
    "healthy",
    "failed",
    "unknown",
  ]),
  profile: ProfileNameSchema,
  source: RollbackSourceSchema,
  targets: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString),
  versions: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString),
});

export type RollbackReceipt = typeof RollbackReceiptSchema.Type;

export const WorkerDriftSchema = Schema.Struct({
  liveVersion: Schema.NonEmptyString,
  resource: Schema.NonEmptyString,
  stateVersion: Schema.NonEmptyString,
  worker: Schema.NonEmptyString,
});

export type WorkerDrift = typeof WorkerDriftSchema.Type;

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
  resources: Schema.optionalKey(Schema.Array(Schema.String)),
  step: Schema.Literals([
    "source",
    "preflight",
    "plan",
    "apply",
    "checks",
    "watch",
  ]),
  warnings: Schema.optionalKey(Schema.Array(WorkerWarningSchema)),
}) {
  override get message() {
    const keys = this.keys.length === 0 ? "" : ` (${this.keys.join(", ")})`;

    return refusalMessage(this.reason, `Deploy step ${this.step}${keys}`);
  }
}

export const ChecksRollbackOutcomeSchema = Schema.Literals([
  "rolled-back",
  "rollback-failed",
  "not-attempted",
]);

export const ChecksRollbackSchema = Schema.Struct({
  outcome: ChecksRollbackOutcomeSchema,
  reason: Schema.optionalKey(Schema.String),
  receipt: Schema.optionalKey(RollbackReceiptSchema),
  receiptRecorded: Schema.optionalKey(Schema.Literal(false)).annotateKey({
    description:
      "Present when the rollback receipt above is not the one on disk, because writing it failed or qualification stopped first.",
  }),
}).annotate({
  description:
    "What the driver did about checks that were not healthy after apply. Present only on that path; the deploy outcome stays not healthy either way.",
});

export type ChecksRollback = typeof ChecksRollbackSchema.Type;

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
  rollback: Schema.optionalKey(ChecksRollbackSchema),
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
      "The next step when the deploy is refused, failed or partial for a known reason.",
  }),
  keys: Schema.Array(Schema.String),
  outcome: DeployVerdictSchema.fields.outcome,
  profile: Schema.String,
  providerErrors: Schema.optionalKey(Schema.Array(ProviderErrorSchema)),
  reason: Schema.optional(Schema.String),
  resources: Schema.optionalKey(Schema.Array(Schema.String)),
  rollback: Schema.optionalKey(
    Schema.Struct({
      outcome: ChecksRollbackOutcomeSchema,
      reason: Schema.optionalKey(Schema.String),
      receipt: Schema.optionalKey(Schema.String),
    })
  ).annotateKey({
    description:
      "The automatic rollback after unhealthy checks: `rolled-back`, `rollback-failed` or `not-attempted`, why, and the rollback receipt path when one was written.",
  }),
  rollbackReceipt: Schema.optionalKey(Schema.String),
  step: Schema.String,
  verdictPath: Schema.optionalKey(Schema.String).annotateKey({
    description:
      "Absolute path of the full verdict JSON. Absent when the verdict could not be written.",
  }),
  warnings: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...WorkerWarningSchema.fields,
        fix: Schema.String,
      })
    )
  ).annotateKey({
    description:
      "Workers whose live version the driver could not prove. Each names the Worker, why, and what to do by hand.",
  }),
});

export type DeployReport = typeof DeployReportSchema.Type;

const rollbackSummary = (
  rollback: ChecksRollback
): NonNullable<DeployReport["rollback"]> => {
  const summary =
    rollback.reason === undefined
      ? { outcome: rollback.outcome }
      : { outcome: rollback.outcome, reason: rollback.reason };

  return rollback.receipt === undefined || rollback.receiptRecorded === false
    ? summary
    : {
        ...summary,
        receipt: `${profileFolder(".rat/deploy", rollback.receipt.profile)}/last-rollback.json`,
      };
};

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
    verdict.receipt?.profile === undefined ||
    Object.keys(verdict.receipt.previousVersions ?? {}).length === 0 ||
    verdict.rollback?.reason === "no-worker-version-changed"
      ? withResources
      : {
          ...withResources,
          rollbackReceipt: `${profileFolder(".rat/deploy", verdict.receipt.profile)}/last-apply.json`,
        };

  const withRollback =
    verdict.rollback === undefined
      ? withReceipt
      : { ...withReceipt, rollback: rollbackSummary(verdict.rollback) };

  const fix =
    verdict.outcome === "refused" ||
    verdict.outcome === "failed" ||
    verdict.outcome === "partial" ||
    verdict.rollback !== undefined
      ? refusalFix(verdict.reason)
      : undefined;

  const withFix = fix === undefined ? withRollback : { ...withRollback, fix };

  const withWarnings =
    verdict.warnings === undefined || verdict.warnings.length === 0
      ? withFix
      : {
          ...withFix,
          warnings: verdict.warnings.map((warning) => ({
            ...warning,
            fix: warningFix(warning.reason),
          })),
        };

  return verdictPath === undefined
    ? withWarnings
    : { ...withWarnings, verdictPath };
};
