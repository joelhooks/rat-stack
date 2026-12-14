import { make } from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { Catalog, CatalogHandlers } from "../src/Catalog.model.ts";
import { CatalogMemory } from "../src/Catalog/CatalogMemory.ts";
import { CatalogStore } from "../src/Catalog/CatalogStore.ts";
import { DismissFeedback } from "../src/Feedback/DismissFeedback.command.ts";
import { Feedback } from "../src/Feedback/Feedback.aggregate.ts";
import { FeedbackId } from "../src/Feedback/Feedback.id.ts";
import { FeedbackDetail } from "../src/Feedback/FeedbackDetail.ts";
import { FeedbackStatus } from "../src/Feedback/FeedbackValues.ts";
import type { FeedbackInboxEntry } from "../src/Feedback/FeedbackValues.ts";
import { RecordFeedback } from "../src/Feedback/RecordFeedback.command.ts";
import { ResolveFeedback } from "../src/Feedback/ResolveFeedback.command.ts";
import { Operator } from "../src/Operator.context.ts";

const epoch = 1_767_225_600_000;

const minute = 60_000;

const feedbackIndex = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 2 })
);

const Step = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("report"),
    feedback: feedbackIndex,
    minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
    agent: Schema.Literals(["first agent", "second agent"]),
  }),
  Schema.Struct({ op: Schema.Literal("resolve"), feedback: feedbackIndex }),
  Schema.Struct({ op: Schema.Literal("dismiss"), feedback: feedbackIndex }),
]);

const History = Schema.Array(Step).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(24)
);

interface ModelReport {
  readonly at: number;
  readonly order: number;
  readonly detail: typeof FeedbackDetail.Type;
}

interface ModelFeedback {
  status: "unreported" | typeof FeedbackStatus.Type;
  readonly reports: ModelReport[];
}

const idOf = (index: number) =>
  FeedbackId.make(`feedback:${String(index).repeat(64)}`);

const detailOf = (
  index: number,
  agent: string
): typeof FeedbackDetail.Type => ({
  kind: "bug",
  subject: `subject ${index}`,
  expected: "the tool answers",
  actual: "the tool fails",
  agent,
});

const world = () => {
  const { control, layer } = make({ manual: true });

  return {
    drain: control.drain,
    layer: Catalog.layer(CatalogHandlers).pipe(
      Layer.provideMerge(Layer.mergeAll(layer, CatalogMemory))
    ),
  };
};

const expectedInbox = (
  model: ReadonlyMap<number, ModelFeedback>,
  status: typeof FeedbackStatus.Type
) =>
  [...model.entries()]
    .flatMap(([index, entry]): (typeof FeedbackInboxEntry.Type)[] => {
      const ordered = entry.reports.toSorted(
        (left, right) => left.at - right.at || left.order - right.order
      );

      const first = ordered.at(0);
      const last = ordered.at(-1);

      return entry.status === status &&
        first !== undefined &&
        last !== undefined
        ? [
            {
              id: idOf(index),
              detail: last.detail,
              reports: ordered.length,
              firstReportedAt: DateTime.makeUnsafe(epoch + first.at * minute),
              lastReportedAt: DateTime.makeUnsafe(epoch + last.at * minute),
              status,
            },
          ]
        : [];
    })
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(right.lastReportedAt) -
          DateTime.toEpochMillis(left.lastReportedAt) ||
        (left.id < right.id ? -1 : 1)
    );

it.effect.prop(
  "feedback histories merge repeated reports, ignore replays, reopen after resolve or dismiss, and list by status newest first across pages",
  { history: Arbitrary.schema(History) },
  ({ history }) => {
    const { drain, layer } = world();

    return Effect.gen(function* replayFeedbackHistory() {
      const feedback = yield* Feedback;
      const store = yield* CatalogStore;
      const model = new Map<number, ModelFeedback>();
      let order = 0;

      for (const step of history) {
        const current = model.get(step.feedback) ?? {
          status: "unreported",
          reports: [],
        };

        model.set(step.feedback, current);
        const id = idOf(step.feedback);

        if (step.op === "report") {
          const detail = detailOf(step.feedback, step.agent);
          const replay = current.reports.some(({ at }) => at === step.minute);

          const receipt = yield* feedback.send(
            id,
            new RecordFeedback({
              feedback: detail,
              submission: `minute-${step.minute}`,
              observedAt: DateTime.makeUnsafe(epoch + step.minute * minute),
            })
          );

          expect(receipt.reply.outcome).toBe(
            current.reports.length === 0 ? "new" : "merged"
          );

          if (!replay) {
            order += 1;
            current.reports.push({ at: step.minute, order, detail });
            current.status = "open";
          }
        } else {
          const exit = yield* Effect.exit(
            feedback.send(
              id,
              step.op === "resolve"
                ? new ResolveFeedback({ why: "desk fixed it" })
                : new DismissFeedback({ why: "desk declined it" })
            )
          );

          if (current.status === "unreported") {
            expect(Exit.isFailure(exit)).toBe(true);
          } else {
            expect(Exit.isSuccess(exit)).toBe(true);
            current.status = step.op === "resolve" ? "resolved" : "dismissed";
          }
        }
      }

      yield* drain;

      for (const status of FeedbackStatus.literals) {
        const listed: (typeof FeedbackInboxEntry.Type)[] = [];
        let after: string | undefined;

        for (let page = 0; page < 5; page += 1) {
          const result = yield* store.feedbackInbox(
            status === "open" ? {} : { status },
            { take: 1, after }
          );

          listed.push(...result.entries);

          if (result.cursor === null) {
            break;
          }

          after = result.cursor;
        }

        expect(listed).toEqual(expectedInbox(model, status));
      }
    }).pipe(
      Effect.provideService(Operator, { authenticated: true }),
      Effect.provide(layer),
      TestClock.withLive
    );
  },
  { arbitrary: { runs: 100 } }
);

const unsafeCharacters = ["\u0000", "\u001B", "\u0085", "\u202E", "\u2066"];

it.prop(
  "feedback text refuses control and text-direction characters in every field",
  {
    field: Schema.Literals([
      "subject",
      "expected",
      "actual",
      "workaround",
      "agent",
    ]),
    character: Schema.Literals(unsafeCharacters),
  },
  ({ field, character }) => {
    const detail = {
      ...detailOf(0, "agent"),
      workaround: "retry later",
      [field]: `before${character}after`,
    };

    expect(Schema.is(FeedbackDetail)(detail)).toBe(false);
    expect(
      Schema.is(FeedbackDetail)({ ...detail, [field]: "plain text" })
    ).toBe(true);
  }
);
