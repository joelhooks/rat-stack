import { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";

import { helpDeskOver } from "../../src/workshop-help/help-desk.js";
import type { HelpDeskStorage } from "../../src/workshop-help/help-desk.js";
import type { HelpDeskLimits } from "../../src/workshop-help/store.js";

const decodeIds = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String }))
);

export const sqliteHelpDesk = Effect.fnUntraced(function* sqliteHelpDesk(
  limits: HelpDeskLimits
) {
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      })
  );

  const alarm = yield* Ref.make<number | null>(null);

  const storage: HelpDeskStorage = {
    alarmAt: Ref.get(alarm),
    deleteAlarm: Ref.set(alarm, null),
    exec: (query, ...bindings) =>
      Effect.sync(() => database.prepare(query).all(...bindings)),
    setAlarm: (at) => Ref.set(alarm, at),
    transaction: (effect) => effect,
  };

  const desk = yield* helpDeskOver(storage, limits);

  const advance = Effect.fnUntraced(function* advance(millis: number) {
    const target = (yield* Clock.currentTimeMillis) + millis;
    let due = yield* Ref.get(alarm);

    while (due !== null && due <= target) {
      yield* TestClock.adjust(due - (yield* Clock.currentTimeMillis));
      yield* Ref.set(alarm, null);
      yield* desk.alarm;
      due = yield* Ref.get(alarm);
    }

    yield* TestClock.adjust(target - (yield* Clock.currentTimeMillis));
  });

  const storedIds = storage
    .exec("select id from help_reports order by id")
    .pipe(
      Effect.flatMap(decodeIds),
      Effect.map((rows) => rows.map((row) => row.id))
    );

  return { advance, alarmAt: storage.alarmAt, desk, storedIds };
});
