import {
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
} from "effect";

import type { LoopEvent } from "./classifier.ts";
import {
  ClassificationSchema,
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
import { InvalidClassification } from "./invalid-classification.ts";
import { InvalidEventPage } from "./invalid-event-page.ts";
import { InvalidLoopEvent } from "./invalid-loop-event.ts";
import { InvalidReplayMode } from "./invalid-replay-mode.ts";
import { InvalidThresholds } from "./invalid-thresholds.ts";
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
        event: LoopEvent
      ) {
        const partition = yield* recent.get(partitionKey(event));

        const candidates = selectCandidates(
          event,
          Option.getOrElse(partition, () => [])
        );

        const result = yield* classifier.classify({ event, candidates });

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
        const previous = yield* records.get(id);
        let record = previous;

        if (record === null) {
          if (attempt === "refine") {
            return yield* new NoDecisionToRefine();
          }

          const decision = yield* classify(event);

          const receipt = yield* records.send(
            id,
            new RecordDecision({ person, scope, at, eventId, decision })
          );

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
          const refined = yield* classify(event);

          const receipt = yield* records.send(
            id,
            new RefineDecision({
              person,
              scope,
              at,
              eventId,
              decision: refined,
            })
          );

          decision = receipt.reply.record?.decision ?? decision;
        }

        if (mode === "apply") {
          const receipt = yield* Match.value(decision).pipe(
            Match.when({ kind: "Open" }, ({ loopId }) =>
              loops
                .send(loopId, new OpenLoop({ person, scope, at, eventId }))
                .pipe(Effect.asSome)
            ),
            Match.when({ kind: "Update" }, ({ loopId, action }) =>
              loops
                .send(
                  loopId,
                  new UpdateLoop({ person, scope, at, eventId, action })
                )
                .pipe(Effect.asSome)
            ),
            Match.orElse(() => Effect.succeedNone)
          );

          if (Option.isSome(receipt)) {
            yield* recent.get(partitionKey({ person, scope }), {
              atLeast: receipt.value,
            });
          }
        }

        return decision;
      }, Effect.withTracerEnabled(false));

      const process = Effect.fn("LoopRunner.process")(function* process(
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

        const decision = yield* processPrivately(validMode, event, attempt);
        yield* Effect.annotateCurrentSpan("loops.outcome", decision.kind);

        return decision;
      });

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

export const replayPage = Effect.fn("Loops.replayPage")(function* replayPage(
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

  const input = yield* source
    .page(after, replayPageSize)
    .pipe(Effect.withTracerEnabled(false));

  const events = yield* decodePage(input).pipe(
    Effect.mapError(
      (cause) => new InvalidEventPage({ cause: Redacted.make(cause) })
    )
  );

  let next = after;

  for (const { at, eventId } of events) {
    const current = { at, eventId };

    if (next !== null && compareCursors(current, next) <= 0) {
      return yield* new InvalidEventPage();
    }

    next = current;
  }

  const decisions = yield* Effect.forEach((event: LoopEvent) =>
    runner.process(mode, event)
  )(events);

  return { cursor: next, done: events.length === 0, decisions };
});
