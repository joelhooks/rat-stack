import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { Canary } from "./canary.ts";
import { DecoyPath } from "./decoys.ts";
import type { LedgerUnavailable } from "./ledger-unavailable.ts";

export const TarpitStage = Schema.Literals(["observe", "decoys", "game"]);

export const HitOutcome = Schema.Literals([
  "closed",
  "decoy",
  "maze",
  "maze-end",
  "observed",
  "playing",
  "refused",
  "topped-out",
]);

export const AddressTrust = Schema.Literals(["trusted", "untrusted"]);

export const TarpitHit = Schema.Struct({
  addressTrust: AddressTrust,
  at: Schema.Natural,
  day: Schema.Natural,
  decoy: DecoyPath,
  id: Schema.NonEmptyString,
  outcome: HitOutcome,
  planted: Schema.Option(Canary),
  returned: Schema.Array(Canary),
  stage: TarpitStage,
  visitor: Schema.Option(Schema.String),
  visitorSalt: Schema.Literals(["key-derived", "random-daily"]),
});

export interface Settlement {
  readonly alarmWinner: boolean;
  readonly hits: number;
}

export class CanaryEventSink extends Context.Service<
  CanaryEventSink,
  {
    readonly alarm: (
      day: number,
      hits: number
    ) => Effect.Effect<void, LedgerUnavailable>;
    readonly record: (
      hit: typeof TarpitHit.Type
    ) => Effect.Effect<Settlement, LedgerUnavailable>;
  }
>()("@rat-stack/tarpit/ports/CanaryEventSink") {}
