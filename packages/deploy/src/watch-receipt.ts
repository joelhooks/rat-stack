import { VerdictSchema } from "@rat-stack/check-harness";
import { Runtime, Schema } from "effect";

import { RollbackReceiptSchema } from "./contracts.js";
import { ProfileNameSchema } from "./profile-name.js";
import {
  isRefusalReason,
  refusalFix,
  refusalGuide,
  RefusalReasonSchema,
} from "./refusals.js";
import type { RefusalReason } from "./refusals.js";

export const WatchOutcomeSchema = Schema.Literals([
  "passed",
  "held",
  "rolled-back",
  "rollback-failed",
  "crashed",
  "interrupted",
]);

export type WatchOutcome = typeof WatchOutcomeSchema.Type;

export const WatchReceiptSchema = Schema.Struct({
  check: Schema.optionalKey(VerdictSchema),
  fix: Schema.optionalKey(Schema.String),
  operation: Schema.Literal("post-deploy-watch"),
  outcome: WatchOutcomeSchema,
  profile: ProfileNameSchema,
  reason: Schema.String,
  rollback: Schema.optionalKey(RollbackReceiptSchema),
  rollbackReason: Schema.optionalKey(Schema.String),
  rollbackRecorded: Schema.optionalKey(Schema.Literal(false)).annotateKey({
    description:
      "Present when the rollback receipt on disk is not the one in `rollback`: writing it failed.",
  }),
});

export type WatchReceipt = typeof WatchReceiptSchema.Type;

const failureReasons: Record<Exclude<WatchOutcome, "passed">, RefusalReason> = {
  crashed: "post-deploy-watch-crashed",
  held: "post-deploy-watch-held",
  interrupted: "post-deploy-watch-interrupted",
  "rollback-failed": "post-deploy-watch-rollback-failed",
  "rolled-back": "post-deploy-watch-failed",
};

const rollbackStop = (receipt: WatchReceipt) => {
  const failure = receipt.rollback?.failure;

  if (failure !== undefined) {
    return failure;
  }

  return receipt.rollbackReason === undefined
    ? undefined
    : { reason: receipt.rollbackReason };
};

const stopDetail = (
  stop: NonNullable<ReturnType<typeof rollbackStop>>,
  recorded: boolean
) => {
  const at =
    "worker" in stop && stop.worker !== undefined ? ` at ${stop.worker}` : "";

  const checks =
    "checks" in stop && stop.checks !== undefined && stop.checks.length > 0
      ? ` (checks: ${stop.checks.join(", ")})`
      : "";

  const guide = isRefusalReason(stop.reason)
    ? `: ${refusalGuide(stop.reason).why}`
    : ".";

  const unwritten = recorded
    ? ""
    : " `last-rollback.json` was not written, so it does not hold this reason.";

  return ` The rollback stopped${at} with \`${stop.reason}\`${checks}${guide}${unwritten}`;
};

export const watchRecovery = (receipt: WatchReceipt, reason: RefusalReason) => {
  const stop = rollbackStop(receipt);
  const stopFix = stop === undefined ? undefined : refusalFix(stop.reason);

  const fix =
    stopFix !== undefined && stopFix.includes("deploy:rollback")
      ? stopFix
      : refusalGuide(reason).fix;

  return {
    fix: fix.replaceAll("<profile>", receipt.profile),
    why:
      stop === undefined
        ? refusalGuide(reason).why
        : `${refusalGuide(reason).why}${stopDetail(stop, receipt.rollbackRecorded !== false)}`,
  };
};

export const watchReceipt = (
  profile: string,
  outcome: WatchOutcome,
  details: Pick<
    WatchReceipt,
    "check" | "rollback" | "rollbackReason" | "rollbackRecorded"
  > = {}
): WatchReceipt => {
  if (outcome === "passed") {
    return {
      ...details,
      operation: "post-deploy-watch",
      outcome,
      profile,
      reason: "bounded-watch-confirmed",
    };
  }

  const reason = failureReasons[outcome];

  const receipt: WatchReceipt = {
    ...details,
    operation: "post-deploy-watch",
    outcome,
    profile,
    reason,
  };

  return { ...receipt, fix: watchRecovery(receipt, reason).fix };
};

const exitCodes: Record<WatchOutcome, number> = {
  crashed: 5,
  held: 3,
  interrupted: 3,
  passed: 0,
  "rollback-failed": 4,
  "rolled-back": 2,
};

export class DeployWatchFailed extends Schema.TaggedError<
  DeployWatchFailed,
  { readonly brand: unique symbol }
>()("DeployWatchFailed", {
  reason: RefusalReasonSchema,
  receipt: WatchReceiptSchema,
}) {
  override get message() {
    const { check, profile } = this.receipt;
    const named = check === undefined ? "" : ` (${check.reason})`;
    const recovery = watchRecovery(this.receipt, this.reason);

    return `Post-deploy watch for ${profile}${named} refused: ${this.reason}. ${recovery.why} Fix: ${recovery.fix}`;
  }

  override get [Runtime.errorExitCode]() {
    return exitCodes[this.receipt.outcome];
  }

  override readonly [Runtime.errorReported] = true;
}

export const watchFailure = (receipt: WatchReceipt) =>
  receipt.outcome === "passed"
    ? undefined
    : new DeployWatchFailed({
        reason: failureReasons[receipt.outcome],
        receipt,
      });
