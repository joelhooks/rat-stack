import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as TestClock from "effect/testing/TestClock";

import { DailyBudget } from "../src/budget.ts";
import { FakeLedger } from "../src/fake.ts";
import {
  DAY_MILLIS,
  START_DAY,
  ask,
  askAndSettle,
  freshPorts,
  hostRequest,
  mount,
} from "./fixtures/host.ts";

const LIMIT = 6;

const MAX_UNSETTLED = 4;

const Command = Schema.Literals([
  "arrive",
  "arrive",
  "arrive",
  "settle",
  "settle",
  "settle-late",
  "other-isolate",
  "next-day",
]);

const commands = Arbitrary.array(Arbitrary.schema(Command), { maxLength: 80 });

interface Model {
  day: number;
  readonly pending: { readonly day: number }[];
  known: number;
  ledger: number;
}

const pendingToday = ({ day, pending }: Model) =>
  pending.filter((hit) => hit.day === day).length;

const modelOpen = (model: Model) =>
  pendingToday(model) < MAX_UNSETTLED && model.known < LIMIT;

it.effect.prop(
  "the budget opens, counts and closes exactly as the model does",
  { commands },
  ({ commands: history }) =>
    Effect.gen(function* replayBudget() {
      const budget = yield* DailyBudget;

      const model: Model = {
        day: START_DAY,
        known: 0,
        ledger: 0,
        pending: [],
      };

      const settle = Effect.fnUntraced(function* settle(
        hit: { readonly day: number } | undefined
      ) {
        if (hit === undefined) {
          return;
        }

        if (hit.day === model.day) {
          model.ledger += 1;
          model.known = Math.max(model.known, model.ledger);
          yield* budget.settle(hit.day, model.ledger);
        } else {
          yield* budget.settle(hit.day, LIMIT * 10);
        }
      });

      for (const command of history) {
        if (command === "arrive") {
          const admitted = modelOpen(model);
          expect(yield* budget.begin(model.day)).toBe(admitted);

          if (admitted) {
            model.pending.push({ day: model.day });
          }
        } else if (command === "settle") {
          yield* settle(model.pending.shift());
        } else if (command === "settle-late") {
          yield* settle(model.pending.pop());
        } else if (command === "other-isolate") {
          model.ledger += 3;
        } else {
          model.day += 1;
          model.known = 0;
          model.ledger = 0;
        }

        expect(yield* budget.isOpen(model.day)).toBe(modelOpen(model));
      }
    }).pipe(
      Effect.provide(
        Layer.fresh(
          DailyBudget.isolate({
            dailyLimit: LIMIT,
            maxUnsettled: MAX_UNSETTLED,
          })
        )
      )
    )
);

it.effect(
  "a dead ledger closes the tarpit after 20 hits, then a day resets it",
  () =>
    Effect.gen(function* deadLedger() {
      yield* TestClock.setTime(START_DAY * DAY_MILLIS);
      const tarpit = yield* mount();
      const ledger = yield* FakeLedger;
      yield* Ref.update(ledger, (state) => ({ ...state, available: false }));

      const statuses = yield* Effect.replicateEffect(
        askAndSettle(tarpit, hostRequest("/.env")).pipe(
          Effect.map(({ status }) => status)
        ),
        25
      );

      expect(statuses).toEqual([
        ...Array.from({ length: 20 }, () => 200),
        ...Array.from({ length: 5 }, () => 404),
      ]);
      expect((yield* Ref.get(ledger)).attempts).toBe(20);

      yield* TestClock.adjust("1 day");
      expect((yield* ask(tarpit, hostRequest("/.env"))).status).toBe(200);
    }).pipe(freshPorts())
);

it.effect("the daily limit closes the tarpit and raises one alarm", () =>
  Effect.gen(function* dailyLimit() {
    yield* TestClock.setTime(START_DAY * DAY_MILLIS);
    const tarpit = yield* mount();
    const ledger = yield* FakeLedger;

    const statuses = yield* Effect.replicateEffect(
      askAndSettle(tarpit, hostRequest("/.env")).pipe(
        Effect.map(({ status }) => status)
      ),
      LIMIT + 5
    );

    const { alarms, hits } = yield* Ref.get(ledger);

    expect(statuses.filter((status) => status === 200)).toHaveLength(LIMIT);
    expect(hits).toHaveLength(LIMIT);
    expect(alarms).toEqual([{ day: START_DAY, hits: LIMIT }]);
  }).pipe(freshPorts({ dailyLimit: LIMIT }))
);

it.effect("lost writes do not stop the alarm at the daily limit", () =>
  Effect.gen(function* lostWrites() {
    yield* TestClock.setTime(START_DAY * DAY_MILLIS);
    const tarpit = yield* mount();
    const ledger = yield* FakeLedger;
    const probe = askAndSettle(tarpit, hostRequest("/.env"));

    yield* Ref.update(ledger, (state) => ({ ...state, available: false }));
    yield* Effect.replicateEffect(probe, 3);
    yield* Ref.update(ledger, (state) => ({ ...state, available: true }));
    yield* Effect.replicateEffect(probe, LIMIT + 3);

    const { alarms, hits } = yield* Ref.get(ledger);

    expect(hits).toHaveLength(LIMIT);
    expect(alarms).toEqual([{ day: START_DAY, hits: LIMIT }]);
  }).pipe(freshPorts({ dailyLimit: LIMIT }))
);
