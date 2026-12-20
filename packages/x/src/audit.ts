import { Context, Effect, Schema } from "effect";

import { xReadAuditSpan } from "./privacy.js";
import { Count, EpochMillis } from "./schemas.js";
import { CallerId } from "./session.js";

export const ReadAction = Schema.Literals([
  "x_user",
  "x_posts",
  "x_post",
  "x_reception",
  "x_search",
  "x_thread",
  "x_trends",
]);

export const AuditOutcome = Schema.Literals([
  "ok",
  "RateLimited",
  "Unauthorized",
  "NotFound",
  "Unavailable",
  "OutsideWindow",
  "InvalidRegex",
  "aborted",
]);

export const PacedCall = Schema.TaggedStruct("paced", { waitedMs: Count });

export const BudgetRefusal = Schema.TaggedStruct("budget-refused", {
  resetAt: EpochMillis,
});

export const PacingEvent = Schema.Union([PacedCall, BudgetRefusal]);

export const XAuditRecord = Schema.Struct({
  caller: Schema.NullOr(CallerId),
  action: ReadAction,
  time: EpochMillis,
  outcome: AuditOutcome,
  resultCount: Count,
  pacing: Schema.optionalKey(Schema.Array(PacingEvent)),
});

export class XAudit extends Context.Service<
  XAudit,
  {
    readonly record: (record: typeof XAuditRecord.Type) => Effect.Effect<void>;
  }
>()("@rat-stack/x/audit/XAudit") {}

export const auditSpan = Effect.fn(xReadAuditSpan)(function* auditSpan(
  outcome: typeof AuditOutcome.Type
) {
  yield* Effect.annotateCurrentSpan("outcome", outcome);

  if (outcome !== "ok") {
    return yield* Effect.fail(outcome);
  }

  return yield* Effect.void;
});
