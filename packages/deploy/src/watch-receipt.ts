import { VerdictSchema } from "@rat-stack/check-harness";
import { Runtime, Schema } from "effect";

import { RollbackReceiptSchema } from "./contracts.js";
import { ProfileNameSchema } from "./profile-name.js";
import { refusalFix, refusalGuide, RefusalReasonSchema } from "./refusals.js";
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
});

export type WatchReceipt = typeof WatchReceiptSchema.Type;

const failureReasons: Record<Exclude<WatchOutcome, "passed">, RefusalReason> = {
  crashed: "post-deploy-watch-crashed",
  held: "post-deploy-watch-held",
  interrupted: "post-deploy-watch-interrupted",
  "rollback-failed": "post-deploy-watch-rollback-failed",
  "rolled-back": "post-deploy-watch-failed",
};

export const watchReceipt = (
  profile: string,
  outcome: WatchOutcome,
  details: Pick<WatchReceipt, "check" | "rollback" | "rollbackReason"> = {}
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
  const fix = refusalFix(reason)?.replaceAll("<profile>", profile);

  const receipt: WatchReceipt = {
    ...details,
    operation: "post-deploy-watch",
    outcome,
    profile,
    reason,
  };

  return fix === undefined ? receipt : { ...receipt, fix };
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
    const { check, profile, rollback } = this.receipt;
    const named = check === undefined ? "" : ` (${check.reason})`;
    const stopped = rollback?.failure;
    const at = stopped?.worker === undefined ? "" : ` at ${stopped.worker}`;

    const why =
      stopped === undefined
        ? refusalGuide(this.reason).why
        : `${refusalGuide(this.reason).why} The rollback stopped${at} with \`${stopped.reason}\`: ${refusalGuide(stopped.reason).why}`;

    const fix = refusalGuide(stopped?.reason ?? this.reason).fix.replaceAll(
      "<profile>",
      profile
    );

    return `Post-deploy watch for ${profile}${named} refused: ${this.reason}. ${why} Fix: ${fix}`;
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
