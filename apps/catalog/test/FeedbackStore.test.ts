import { it } from "@effect/vitest";
import { CatalogMemory } from "@rat-stack/catalog/Catalog/CatalogMemory";
import { CatalogStore } from "@rat-stack/catalog/Catalog/CatalogStore";
import { FeedbackDismissed } from "@rat-stack/catalog/Feedback/DismissFeedback.command";
import { FeedbackId } from "@rat-stack/catalog/Feedback/Feedback.id";
import { FeedbackStatus } from "@rat-stack/catalog/Feedback/FeedbackValues";
import type {
  FeedbackEventRow,
  FeedbackInboxEntry,
} from "@rat-stack/catalog/Feedback/FeedbackValues";
import { FeedbackReported } from "@rat-stack/catalog/Feedback/RecordFeedback.command";
import { FeedbackResolved } from "@rat-stack/catalog/Feedback/ResolveFeedback.command";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { SqliteCatalog } from "./SqliteCatalog.ts";

const epoch = 1_767_225_600_000;

const minute = 60_000;

const Change = Schema.Struct({
  feedback: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  change: Schema.Union([
    Schema.Struct({
      tag: Schema.Literal("report"),
      minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
      subject: Schema.Literals(["alpha", "beta"]),
    }),
    Schema.Struct({ tag: Schema.Literal("resolve") }),
    Schema.Struct({ tag: Schema.Literal("dismiss") }),
  ]),
});

const Changes = Schema.Array(Change).check(Schema.isMaxLength(24));

const idOf = (index: number) =>
  FeedbackId.make(`feedback:${String(index).repeat(64)}`);

interface ModelReport {
  readonly at: number;
  readonly seq: number;
  readonly subject: string;
}

const rowsOf = (changes: typeof Changes.Type) =>
  changes.map((change, index): typeof FeedbackEventRow.Type => {
    const feedback = idOf(change.feedback);

    const base = {
      feedback,
      stream: `Feedback/${feedback}`,
      seq: index + 1,
      recordedAt: DateTime.makeUnsafe(epoch + 100 * minute),
    };

    if (change.change.tag === "resolve") {
      return { ...base, event: new FeedbackResolved({ why: "desk" }) };
    }

    if (change.change.tag === "dismiss") {
      return { ...base, event: new FeedbackDismissed({ why: "desk" }) };
    }

    return {
      ...base,
      event: new FeedbackReported({
        feedback: {
          kind: "confusing",
          subject: change.change.subject,
          expected: "a clear answer",
          actual: "an unclear answer",
        },
        submission: `minute-${change.change.minute}`,
        observedAt: DateTime.makeUnsafe(epoch + change.change.minute * minute),
      }),
    };
  });

const expectedOf = (
  changes: typeof Changes.Type,
  status: typeof FeedbackStatus.Type
) => {
  const model = new Map<
    number,
    { status: typeof FeedbackStatus.Type; readonly reports: ModelReport[] }
  >();

  for (const [index, { feedback, change }] of changes.entries()) {
    const current = model.get(feedback) ?? { status: "open", reports: [] };
    model.set(feedback, current);

    if (change.tag === "report") {
      current.status = "open";
      current.reports.push({
        at: change.minute,
        seq: index + 1,
        subject: change.subject,
      });
    } else {
      current.status = change.tag === "resolve" ? "resolved" : "dismissed";
    }
  }

  return [...model.entries()]
    .flatMap(([index, entry]): (typeof FeedbackInboxEntry.Type)[] => {
      const ordered = entry.reports.toSorted(
        (left, right) => left.at - right.at || left.seq - right.seq
      );

      const first = ordered.at(0);
      const last = ordered.at(-1);

      return entry.status === status &&
        first !== undefined &&
        last !== undefined
        ? [
            {
              id: idOf(index),
              detail: {
                kind: "confusing",
                subject: last.subject,
                expected: "a clear answer",
                actual: "an unclear answer",
              },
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
};

for (const { name, layer } of [
  { name: "memory", layer: CatalogMemory },
  { name: "D1 SQL on SQLite", layer: SqliteCatalog },
]) {
  it.effect.prop(
    `${name}: FeedbackInbox lists each status newest report first, across replay and keyset pages`,
    { changes: Arbitrary.schema(Changes) },
    ({ changes }) =>
      Effect.gen(function* listGeneratedFeedback() {
        const store = yield* CatalogStore;
        const rows = rowsOf(changes);

        yield* store.recordFeedback(rows.toReversed());
        yield* store.recordFeedback(rows);

        for (const status of FeedbackStatus.literals) {
          const listed: (typeof FeedbackInboxEntry.Type)[] = [];
          let after: string | undefined;

          for (let page = 0; page < 10; page += 1) {
            const result = yield* store.feedbackInbox(
              { status },
              { take: 2, after }
            );

            listed.push(...result.entries);

            if (result.cursor === null) {
              break;
            }

            after = result.cursor;
          }

          expect(listed).toEqual(expectedOf(changes, status));
        }
      }).pipe(Effect.provide(layer)),
    { arbitrary: { runs: 100 } }
  );
}

it.effect("refuses a feedback cursor from another status", () =>
  Effect.gen(function* refuseForeignCursor() {
    const store = yield* CatalogStore;

    yield* store.recordFeedback(
      rowsOf(
        [0, 1].map((feedback) => ({
          feedback,
          change: { tag: "report", minute: feedback, subject: "alpha" },
        }))
      )
    );

    const page = yield* store.feedbackInbox({}, { take: 1, after: undefined });
    expect(page.cursor).not.toBeNull();

    const refused = yield* store
      .feedbackInbox(
        { status: "resolved" },
        { take: 1, after: page.cursor ?? undefined }
      )
      .pipe(Effect.flip);

    expect(refused._tag).toBe("InvalidCatalogCursor");
  }).pipe(Effect.provide(SqliteCatalog))
);
