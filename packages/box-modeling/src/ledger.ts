import { Context, Effect, Layer, Option, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { Patch } from "./patch.js";
import { AgentName } from "./refusals.js";
import type {
  BuiltOn,
  MorphApproved,
  NotYours,
  PointsLocked,
  RegionClaimed,
  SeamNeedsBoth,
  StaleRevision,
  Unknown,
  VersionNeeded,
} from "./refusals.js";
import {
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
  RULES,
  SharedModel,
  SharedModels,
} from "./shared-model.js";
import type { SharedState } from "./shared-model.js";
import { EventFile, sqlitePlatform } from "./sqlite-host.js";
import { namedStoreFailures, StoreBroken } from "./store-failures.js";
import type { StoreFailure } from "./store-failures.js";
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
  replaces: Schema.optionalKey(Schema.Natural),
});

export type LandedMove = typeof LandedEvent.Type;

const decodeMove = Schema.decodeUnknownOption(LandedEvent);

const isKnownEvent = Schema.is(
  Schema.Struct({
    _tag: Schema.Literals([
      "RegionTaken",
      "RegionReleased",
      "RegionLent",
      "SeamDeclared",
      "SeamAgreed",
      "RequestOpened",
      "RequestSent",
      "RequestDeclined",
      "NotePinned",
      "NoteClosed",
      "AgentCheckedIn",
      "MorphChecked",
      "MorphSettled",
      "MorphReopened",
    ]),
  })
);

export type LedgerFailure = typeof StoreFailure.Type;

export type CommitRefusal =
  | BuiltOn
  | MorphApproved
  | PointsLocked
  | RegionClaimed
  | SeamNeedsBoth
  | StaleRevision
  | Unknown
  | VersionNeeded;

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
  readonly replaces?: number;
  readonly blind?: boolean;
}

export interface News {
  readonly moves: readonly LandedMove[];
  readonly position: number;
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
    readonly since: (position: number) => Effect.Effect<News, LedgerFailure>;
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
      seen: number,
      points: readonly string[]
    ) => Effect.Effect<
      void,
      NotYours | StaleRevision | Unknown | LedgerFailure
    >;
    readonly reopenMorph: (
      morph: string,
      why: string
    ) => Effect.Effect<void, NotYours | Unknown | LedgerFailure>;
    readonly confirmSent: (
      request: string
    ) => Effect.Effect<void, LedgerFailure>;
  }
>()("@rat-stack/box-modeling/ledger") {}

const MEMORY = ":memory:";

export const eventsOf = (config: typeof LedgerConfig.Type) =>
  EventFile.layer({
    file: config.file,
    rules: RULES,
    writer: config.agent,
  });

export const ledgerLayer = (
  config: typeof LedgerConfig.Type,
  events = eventsOf(config)
) => {
  const models = SharedModels.layer(Layer.empty).pipe(
    Layer.provide(sqlitePlatform),
    Layer.provide(SecureRandom.layerWebCrypto)
  );

  return Layer.effect(
    Ledger,
    Effect.gen(function* makeLedger() {
      const shared = yield* SharedModel;
      const file = yield* EventFile;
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

      yield* Effect.exit(speak(shared.get(ref)));

      return Ledger.of({
        agent: config.agent,
        directs,
        review: config.review ?? [],
        name: config.model,
        shared: config.file !== MEMORY,
        since: Effect.fn("Ledger.since")(function* since(position) {
          const rows = yield* file.since(`SharedModel/${id}`, position);

          const moves: LandedMove[] = [];

          for (const { sequence, event } of rows) {
            const move = decodeMove(event);

            if (Option.isSome(move)) {
              moves.push(move.value);
            } else if (!isKnownEvent(event)) {
              return yield* new StoreBroken({
                cause: `Event ${sequence} can't be read.`,
              });
            }
          }

          return {
            moves,
            position: rows.at(-1)?.sequence ?? position,
          };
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
        approveMorph: Effect.fn("Ledger.approveMorph")(
          (morph, version, points) =>
            speak(
              shared.send(
                ref,
                new ApproveMorph({ morph, seen: version, points })
              )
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
