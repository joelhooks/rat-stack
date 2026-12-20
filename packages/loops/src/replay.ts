import {
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
} from "effect";

import type { CandidateLoop, LoopEvent } from "./classifier.ts";
import {
  ClassificationSchema,
  ClassifierUnavailable,
  LoopClassifier,
  LoopEventSchema,
} from "./classifier.ts";
import {
  decide,
  defaultThresholds,
  selectCandidates,
  ThresholdsSchema,
} from "./decision.ts";
import type { Thresholds } from "./decision.ts";
import { EventIdentityConflict } from "./event-identity-conflict.ts";
import { EventSourceUnavailable } from "./event-source-unavailable.ts";
import { InvalidClassification } from "./invalid-classification.ts";
import { InvalidEventPage } from "./invalid-event-page.ts";
import { InvalidLoopEvent } from "./invalid-loop-event.ts";
import { InvalidReplayMode } from "./invalid-replay-mode.ts";
import { InvalidThresholds } from "./invalid-thresholds.ts";
import { LoopStorageUnavailable } from "./loop-storage-unavailable.ts";
import {
  Loop,
  OpenLoop,
  partitionKey,
  RecentLoops,
  UpdateLoop,
} from "./loop.ts";
import type { ReplayMode } from "./model.ts";
import {
  EventDecision,
  RecordDecision,
  RefineDecision,
  ReplayModeSchema,
} from "./model.ts";
import { NoDecisionToRefine } from "./no-decision-to-refine.ts";
import { privateSpan } from "./private-span.ts";
import type { ReplayCursor } from "./source.ts";
import {
  compareCursors,
  EventSource,
  ReplayCursorSchema,
  replayPageSize,
} from "./source.ts";

const decodeEvent = Schema.decodeUnknownEffect(LoopEventSchema);

const decodeClassification = Schema.decodeUnknownEffect(ClassificationSchema);

const decodeMode = Schema.decodeUnknownEffect(ReplayModeSchema);

const decodeThresholds = Schema.decodeUnknownEffect(ThresholdsSchema);

const storage =
  (operation: LoopStorageUnavailable["operation"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new LoopStorageUnavailable({ operation, cause: Redacted.make(cause) })
      ),
      Effect.catchDefect(() =>
        Effect.fail(new LoopStorageUnavailable({ operation }))
      )
    );

export class LoopRunner extends Context.Service<LoopRunner>()(
  "@rat-stack/loops/replay/LoopRunner",
  {
    make: Effect.fn("LoopRunner.make")(function* make(
      config: Thresholds = defaultThresholds
    ) {
      const thresholds = yield* decodeThresholds(config).pipe(
        Effect.mapError(
          (cause) => new InvalidThresholds({ cause: Redacted.make(cause) })
        )
      );

      const loops = yield* Loop;
      const recent = yield* RecentLoops;
      const records = yield* EventDecision;
      const classifier = yield* LoopClassifier;

      const classify = Effect.fn("LoopRunner.classify")(function* classify(
        event: LoopEvent,
        candidates: readonly CandidateLoop[]
      ) {
        const result = yield* classifier
          .classify({ event, candidates })
          .pipe(
            Effect.catchDefect(() => Effect.fail(new ClassifierUnavailable()))
          );

        const score = yield* decodeClassification(result).pipe(
          Effect.mapError(
            (cause) =>
              new InvalidClassification({ cause: Redacted.make(cause) })
          )
        );

        const allowed = new Set(candidates.map(({ loopId }) => loopId));
        const ids = new Set(score.candidates.map(({ loopId }) => loopId));

        if (
          ids.size !== score.candidates.length ||
          (score.chosen !== "new" && !allowed.has(score.chosen)) ||
          score.candidates.some(({ loopId }) => !allowed.has(loopId))
        ) {
          return yield* new InvalidClassification();
        }

        return decide(event, candidates, score, thresholds);
      }, Effect.withTracerEnabled(false));

      const processPrivately = Effect.fnUntraced(function* processPrivately(
        mode: ReplayMode,
        event: LoopEvent,
        attempt: "initial" | "refine"
      ) {
        const { person, scope, at, eventId } = event;

        const id = JSON.stringify([mode, eventId]);
        const previous = yield* records.get(id).pipe(storage("read"));
        let record = previous;

        if (record === null) {
          if (attempt === "refine") {
            return yield* new NoDecisionToRefine();
          }

          const partition = yield* recent
            .get(partitionKey(event))
            .pipe(storage("read"));

          const candidates = selectCandidates(
            event,
            Option.getOrElse(partition, () => [])
          );

          const decision = yield* classify(event, candidates);

          const receipt = yield* records
            .send(
              id,
              new RecordDecision({ person, scope, at, eventId, decision })
            )
            .pipe(storage("write"));

          ({ record } = receipt.reply);
        }

        if (
          record?.person !== person ||
          record.scope !== scope ||
          record.at !== at
        ) {
          return yield* new EventIdentityConflict();
        }

        let { decision } = record;

        if (attempt === "refine" && decision.kind === "Escalate") {
          const candidates = yield* Effect.forEach((loopId: string) =>
            loops.get(loopId).pipe(
              storage("read"),
              Effect.map(({ summary }) =>
                summary !== null &&
                partitionKey(summary) === partitionKey(event)
                  ? [{ ...summary, loopId }]
                  : []
              )
            )
          )(decision.candidateIds);

          const refined = yield* classify(event, candidates.flat());

          const receipt = yield* records
            .send(
              id,
              new RefineDecision({
                person,
                scope,
                at,
                eventId,
                decision: refined,
              })
            )
            .pipe(storage("write"));

          decision = receipt.reply.record?.decision ?? decision;
        }

        if (mode === "apply") {
          const receipt = yield* Match.value(decision).pipe(
            Match.when({ kind: "Open" }, ({ loopId, title }) =>
              loops
                .send(
                  loopId,
                  new OpenLoop({ person, scope, at, eventId, title })
                )
                .pipe(Effect.asSome, storage("write"))
            ),
            Match.when({ kind: "Update" }, ({ loopId, action }) =>
              loops
                .send(
                  loopId,
                  new UpdateLoop({ person, scope, at, eventId, action })
                )
                .pipe(
                  Effect.asSome,
                  Effect.catchTag("StaleLoopUpdate", () =>
                    Effect.succeed("stale" as const)
                  ),
                  storage("write")
                )
            ),
            Match.orElse(() => Effect.succeedNone)
          );

          if (receipt === "stale") {
            return { decision, application: "stale" } as const;
          }

          if (Option.isSome(receipt)) {
            yield* recent
              .get(partitionKey({ person, scope }), {
                atLeast: receipt.value,
              })
              .pipe(storage("catch-up"));

            return { decision, application: "applied" } as const;
          }
        }

        return { decision, application: "not-requested" } as const;
      }, Effect.withTracerEnabled(false));

      const process = Effect.fnUntraced(function* process(
        mode: ReplayMode,
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- this ingestion boundary decodes unknown input before using it
        input: unknown,
        attempt: "initial" | "refine" = "initial"
      ) {
        const event = yield* decodeEvent(input).pipe(
          Effect.mapError(
            (cause) => new InvalidLoopEvent({ cause: Redacted.make(cause) })
          )
        );

        const validMode = yield* decodeMode(mode).pipe(
          Effect.mapError(
            (cause) => new InvalidReplayMode({ cause: Redacted.make(cause) })
          )
        );

        const result = yield* processPrivately(validMode, event, attempt);
        yield* Effect.annotateCurrentSpan({
          "loops.outcome": result.decision.kind,
          "loops.application": result.application,
        });

        return result;
      }, privateSpan("LoopRunner.process"));

      return { process };
    }),
  }
) {
  static layer(config: Thresholds = defaultThresholds) {
    return Layer.effect(LoopRunner, LoopRunner.make(config));
  }
}

const decodePage = Schema.decodeUnknownEffect(
  Schema.Array(LoopEventSchema).check(Schema.isMaxLength(replayPageSize))
);

const decodeCursor = Schema.decodeUnknownEffect(
  Schema.NullOr(ReplayCursorSchema)
);

export const replayPage = Effect.fnUntraced(function* replayPage(
  mode: ReplayMode,
  cursor: ReplayCursor | null
) {
  const runner = yield* LoopRunner;
  const source = yield* EventSource;

  const after = yield* decodeCursor(cursor).pipe(
    Effect.mapError(
      (cause) => new InvalidEventPage({ cause: Redacted.make(cause) })
    )
  );

  const input = yield* source.page(after, replayPageSize).pipe(
    Effect.catchDefect(() => Effect.fail(new EventSourceUnavailable())),
    Effect.withTracerEnabled(false)
  );

  const events = yield* decodePage(input).pipe(
    Effect.mapError(
      (cause) => new InvalidEventPage({ cause: Redacted.make(cause) })
    )
  );

  let next = after;
  const eventIds = new Set(after === null ? [] : [after.eventId]);

  for (const { at, eventId } of events) {
    const current = { at, eventId };

    if (next !== null && compareCursors(current, next) <= 0) {
      return yield* new InvalidEventPage();
    }

    if (eventIds.has(eventId)) {
      return yield* new InvalidEventPage();
    }

    eventIds.add(eventId);
    next = current;
  }

  const outcomes = yield* Effect.forEach((event: LoopEvent) =>
    runner.process(mode, event)
  )(events);

  return {
    cursor: next,
    done: events.length === 0,
    decisions: outcomes.map(({ decision }) => decision),
    outcomes,
  };
}, privateSpan("Loops.replayPage"));
