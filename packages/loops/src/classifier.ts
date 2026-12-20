import { Context, Effect, Layer, Schema } from "effect";

import type { ClassifierUnavailable } from "./classifier-unavailable.ts";

export { ClassifierUnavailable } from "./classifier-unavailable.ts";

export const Identity = Schema.NonEmptyString.check(Schema.isPattern(/\S/u));

export const Scope = Schema.Literals(["work", "personal", "family"]);

export const Timestamp = Schema.Int;

export const LoopEventSchema = Schema.Struct({
  eventId: Identity,
  surface: Identity,
  person: Identity,
  scope: Scope,
  at: Timestamp,
  text: Schema.String,
  links: Schema.Array(Schema.String),
  context: Schema.Array(
    Schema.Struct({ role: Identity, at: Timestamp, text: Schema.String })
  ),
});

export type LoopEvent = typeof LoopEventSchema.Type;

export const LoopState = Schema.Literals(["open", "waiting", "closed"]);

export const LoopTitle = Identity.check(Schema.isMaxLength(60));

export const LoopSummary = Identity.check(Schema.isMaxLength(280));

export const CandidateLoopSchema = Schema.Struct({
  loopId: Identity,
  person: Identity,
  scope: Scope,
  title: Identity,
  summary: Schema.optional(LoopSummary),
  state: LoopState,
  opened: Timestamp,
  updated: Timestamp,
  projectId: Schema.optional(Identity),
});

export type CandidateLoop = typeof CandidateLoopSchema.Type;

export const Probability = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 1 })
);

export const Action = Schema.Literals([
  "open",
  "advance",
  "waiting",
  "close",
  "noise",
]);

export const ClassificationSchema = Schema.Struct({
  candidates: Schema.Array(Schema.Struct({ loopId: Identity, p: Probability })),
  fits: Probability,
  chosen: Identity,
  action: Action,
  pAction: Probability,
  model: Identity,
  title: Schema.optional(LoopTitle),
  latencyMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});

export type Classification = typeof ClassificationSchema.Type;

export const ClassifierInputSchema = Schema.Struct({
  event: LoopEventSchema,
  candidates: Schema.Array(CandidateLoopSchema).check(Schema.isMaxLength(20)),
});

export type ClassifierInput = typeof ClassifierInputSchema.Type;

export class LoopClassifier extends Context.Service<
  LoopClassifier,
  {
    readonly classify: (
      input: ClassifierInput
    ) => Effect.Effect<Classification, ClassifierUnavailable>;
  }
>()("@rat-stack/loops/classifier/LoopClassifier") {
  static fake(score: (input: ClassifierInput) => Classification) {
    return Layer.succeed(LoopClassifier, {
      classify: Effect.fn("LoopClassifier.fake")(function* classify(
        input: ClassifierInput
      ) {
        return yield* Effect.sync(() => score(input));
      }),
    });
  }
}
