import { Context, Effect, Layer, Ref } from "effect";

export const DEFAULT_DAILY_LIMIT = 5000;

export const DEFAULT_MAX_UNSETTLED = 20;

export interface BudgetLimits {
  readonly dailyLimit?: number | undefined;
  readonly maxUnsettled?: number | undefined;
}

interface BudgetState {
  readonly day: number;
  readonly settledHits: number;
  readonly unsettled: number;
}

const freshDay = (day: number): BudgetState => ({
  day,
  settledHits: 0,
  unsettled: 0,
});

const onDay = (state: BudgetState, day: number) =>
  day > state.day ? freshDay(day) : state;

const isWithin = (
  { day, settledHits, unsettled }: BudgetState,
  today: number,
  { dailyLimit, maxUnsettled }: BudgetLimits
) =>
  day === today &&
  unsettled < (maxUnsettled ?? DEFAULT_MAX_UNSETTLED) &&
  settledHits < (dailyLimit ?? DEFAULT_DAILY_LIMIT);

export class DailyBudget extends Context.Service<
  DailyBudget,
  {
    readonly begin: (day: number) => Effect.Effect<boolean>;
    readonly isOpen: (day: number) => Effect.Effect<boolean>;
    readonly settle: (day: number, hits: number) => Effect.Effect<void>;
  }
>()("@rat-stack/tarpit/budget/DailyBudget") {
  static readonly isolate = (limits: BudgetLimits = {}) =>
    Layer.effect(
      DailyBudget,
      Effect.gen(function* makeIsolateBudget() {
        const held = yield* Ref.make(freshDay(-1));

        return DailyBudget.of({
          begin: Effect.fnUntraced(function* begin(day) {
            return yield* Ref.modify(held, (current) => {
              const state = onDay(current, day);

              return isWithin(state, day, limits)
                ? [true, { ...state, unsettled: state.unsettled + 1 }]
                : [false, state];
            });
          }),
          isOpen: Effect.fnUntraced(function* isOpen(day) {
            return isWithin(onDay(yield* Ref.get(held), day), day, limits);
          }),
          settle: Effect.fnUntraced(function* settle(day, hits) {
            yield* Ref.update(held, (state) =>
              state.day === day
                ? {
                    day,
                    settledHits: Math.max(state.settledHits, hits),
                    unsettled: Math.max(state.unsettled - 1, 0),
                  }
                : state
            );
          }),
        });
      })
    );
}
