import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Patch } from "./patch.js";
import {
  AgentName,
  ApproveMorph,
  AskFor,
  CheckMorph,
  ClaimRegion,
  CommitMove,
  ConfirmSent,
  CurrentSpeaker,
  DeclareSeam,
  ModelName,
  PinNote,
  ReopenMorph,
  SharedModel,
  SharedModels,
} from "./shared-model.js";
import type {
  BuiltOn,
  MorphApproved,
  NotYours,
  RegionClaimed,
  SeamNeedsBoth,
  SharedState,
  StaleRevision,
  Unknown,
} from "./shared-model.js";
import { EventFile, sqlitePlatform } from "./sqlite-host.js";
import { StoreBroken, StoreBusy } from "./store-failures.js";
import { Vector } from "./vector.js";
import { View } from "./view.js";

const LandedEvent = Schema.TaggedStruct("MoveLanded", {
  revision: Schema.Natural,
  by: AgentName,
  did: Schema.String,
  patch: Patch,
  undoes: Schema.NullOr(Schema.Natural),
  place: Schema.NullOr(Vector),
  at: Schema.Natural,
});

export type LandedMove = typeof LandedEvent.Type;

const decodeMove = Schema.decodeUnknownOption(LandedEvent);

export type LedgerFailure = StoreBusy | StoreBroken;

export type CommitRefusal =
  | BuiltOn
  | MorphApproved
  | RegionClaimed
  | SeamNeedsBoth
  | StaleRevision
  | Unknown;

export interface Draft {
  readonly base: number;
  readonly did: string;
  readonly patch: typeof Patch.Type;
  readonly reads: {
    readonly points: readonly string[];
    readonly faces: readonly string[];
    readonly names: readonly string[];
  };
  readonly undoes: number | null;
  readonly place: typeof Vector.Type | null;
}

export const LedgerConfig = Schema.Struct({
  file: Schema.String,
  model: Schema.NonEmptyString,
  agent: AgentName,
  directs: Schema.optionalKey(Schema.Boolean),
  review: Schema.optionalKey(
    Schema.NonEmptyArray(View).annotate({
      description:
        "The views the director must have looked at, in this order, on the rest pose and on the morph alone at full share, before approving it.",
    })
  ),
});

export class Ledger extends Context.Service<
  Ledger,
  {
    readonly agent: string;
    readonly directs: boolean;
    readonly review: readonly (typeof View.Type)[];
    readonly name: string;
    readonly shared: boolean;
    readonly fresh: Effect.Effect<readonly LandedMove[], LedgerFailure>;
    readonly commit: (
      draft: Draft
    ) => Effect.Effect<number, CommitRefusal | LedgerFailure>;
    readonly facts: Effect.Effect<typeof SharedState.Type, LedgerFailure>;
    readonly claim: (
      region: string,
      points: readonly string[],
      quietMinutes: number,
      morph?: string
    ) => Effect.Effect<void, RegionClaimed | Unknown | LedgerFailure>;
    readonly pin: (
      note: string,
      text: string,
      points: readonly string[]
    ) => Effect.Effect<void, Unknown | LedgerFailure>;
    readonly declareSeam: (
      seam: string,
      points: readonly string[],
      sides: readonly [string, string]
    ) => Effect.Effect<void, NotYours | Unknown | LedgerFailure>;
    readonly ask: (
      request: string,
      kind: "region" | "seam",
      about: string
    ) => Effect.Effect<void, Unknown | LedgerFailure>;
    readonly checkMorph: (
      morph: string,
      seen: number
    ) => Effect.Effect<void, NotYours | Unknown | LedgerFailure>;
    readonly approveMorph: (
      morph: string,
      seen: number
    ) => Effect.Effect<void, NotYours | Unknown | LedgerFailure>;
    readonly reopenMorph: (
      morph: string,
      why: string
    ) => Effect.Effect<void, NotYours | Unknown | LedgerFailure>;
    readonly confirmSent: (
      request: string
    ) => Effect.Effect<void, LedgerFailure>;
  }
>()("@rat-stack/box-modeling/ledger") {}

const isBusy = Schema.is(StoreBusy);

const isBroken = Schema.is(StoreBroken);

const namedStoreFailures = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.catchCause((cause) => {
      const defect = Cause.findDefect(cause);
      const found = Result.isSuccess(defect) ? defect.success : undefined;

      return isBusy(found) || isBroken(found)
        ? Effect.fail<E | LedgerFailure>(found)
        : Effect.failCause<E | LedgerFailure>(cause);
    })
  );

const MEMORY = ":memory:";

export const ledgerLayer = (config: typeof LedgerConfig.Type) => {
  const events = EventFile.layer(config.file);

  const models = SharedModels.layer(Layer.empty).pipe(
    Layer.provide(sqlitePlatform),
    Layer.provide(SecureRandom.layerWebCrypto)
  );

  return Layer.effect(
    Ledger,
    Effect.gen(function* makeLedger() {
      const shared = yield* SharedModel;
      const file = yield* EventFile;
      const seen = yield* Ref.make(0);
      const id = ModelName.make(config.model);
      const ref = SharedModel.ref(id);
      const directs = config.directs ?? false;

      const speak = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        namedStoreFailures(
          Effect.provideService(work, CurrentSpeaker, {
            name: config.agent,
            directs,
          })
        );

      return Ledger.of({
        agent: config.agent,
        directs,
        review: config.review ?? [],
        name: config.model,
        shared: config.file !== MEMORY,
        fresh: Effect.gen(function* fresh() {
          const last = yield* Ref.get(seen);
          const rows = yield* file.since(`SharedModel/${id}`, last);
          const newest = rows.at(-1);

          if (newest !== undefined) {
            yield* Ref.set(seen, newest.sequence);
          }

          return rows.flatMap(({ event }) => Option.toArray(decodeMove(event)));
        }),
        commit: Effect.fn("Ledger.commit")(function* commit(draft) {
          const { reply } = yield* speak(
            shared.send(ref, new CommitMove(draft))
          );

          return reply.revision;
        }),
        facts: speak(shared.get(ref)),
        claim: Effect.fn("Ledger.claim")(
          (region, points, quietMinutes, morph) =>
            speak(
              shared.send(
                ref,
                new ClaimRegion(
                  morph === undefined
                    ? { region, points, quietMinutes }
                    : { region, points, quietMinutes, morph }
                )
              )
            ).pipe(Effect.asVoid)
        ),
        pin: Effect.fn("Ledger.pin")((note, text, points) =>
          speak(shared.send(ref, new PinNote({ note, text, points }))).pipe(
            Effect.asVoid
          )
        ),
        declareSeam: Effect.fn("Ledger.declareSeam")((seam, points, sides) =>
          speak(
            shared.send(ref, new DeclareSeam({ seam, points, sides }))
          ).pipe(Effect.asVoid)
        ),
        ask: Effect.fn("Ledger.ask")((request, kind, about) =>
          speak(shared.send(ref, new AskFor({ request, kind, about }))).pipe(
            Effect.asVoid
          )
        ),
        checkMorph: Effect.fn("Ledger.checkMorph")((morph, version) =>
          speak(
            shared.send(ref, new CheckMorph({ morph, seen: version }))
          ).pipe(Effect.asVoid)
        ),
        approveMorph: Effect.fn("Ledger.approveMorph")((morph, version) =>
          speak(
            shared.send(ref, new ApproveMorph({ morph, seen: version }))
          ).pipe(Effect.asVoid)
        ),
        reopenMorph: Effect.fn("Ledger.reopenMorph")((morph, why) =>
          speak(shared.send(ref, new ReopenMorph({ morph, why }))).pipe(
            Effect.asVoid
          )
        ),
        confirmSent: Effect.fn("Ledger.confirmSent")((request) =>
          speak(shared.send(ref, new ConfirmSent({ request }))).pipe(
            Effect.asVoid
          )
        ),
      });
    })
  ).pipe(Layer.provide(models), Layer.provide(events));
};

export const soloLedger = ledgerLayer({
  file: MEMORY,
  model: "model",
  agent: "me",
});
