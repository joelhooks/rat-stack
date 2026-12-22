import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect } from "effect";

import { helpDeskOver } from "./help-desk.js";
import { productionHelpLimits } from "./store.js";
import type {
  HelpDeskLimits,
  HelpFileOutcome,
  HelpListQuery,
  HelpLookup,
  HelpPage,
  NewHelpReport,
} from "./store.js";

export interface HelpDeskOperations {
  readonly alarm: () => Effect.Effect<void, never, RuntimeContext>;
  readonly answer: (
    reportId: string,
    answer: string
  ) => Effect.Effect<typeof HelpLookup.Type>;
  readonly file: (
    report: typeof NewHelpReport.Type
  ) => Effect.Effect<typeof HelpFileOutcome.Type>;
  readonly find: (reportId: string) => Effect.Effect<typeof HelpLookup.Type>;
  readonly list: (
    query: typeof HelpListQuery.Type
  ) => Effect.Effect<typeof HelpPage.Type>;
}

export type HelpDeskDefinition = Effect.Effect<
  Cloudflare.DurableObject<HelpDeskOperations>,
  never,
  Cloudflare.Worker
> &
  (new (_: never) => HelpDeskOperations);

export const defineHelpDesk = (
  name: string,
  limits: HelpDeskLimits
): HelpDeskDefinition => {
  class HelpDeskDefinition extends Cloudflare.DurableObject<HelpDeskDefinition>()(
    name,
    Effect.gen(function* declareHelpDesk() {
      const state = yield* Cloudflare.DurableObjectState;

      // @effect-diagnostics-next-line returnEffectInGen:off -- Alchemy's DurableObject contract returns the per-instance Effect.
      return Effect.gen(function* startHelpDesk() {
        const runtime = yield* Effect.context<RuntimeContext>();

        const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
          effect.pipe(Effect.provideContext(runtime));

        const { alarm, ...operations } = yield* helpDeskOver(
          {
            alarmAt: run(state.storage.getAlarm()),
            deleteAlarm: run(state.storage.deleteAlarm()),
            exec: (query, ...bindings) =>
              run(
                state.storage.sql
                  .exec(query, ...bindings)
                  .pipe(Effect.flatMap((cursor) => cursor.toArray()))
              ),
            setAlarm: (at) => run(state.storage.setAlarm(at)),
            transaction: (effect) =>
              run(state.storage.transaction(effect).pipe(Effect.orDie)),
          },
          limits
        );

        return { ...operations, alarm: () => alarm };
      });
    })
  ) {}

  return HelpDeskDefinition;
};

export const WorkshopHelpDesk = defineHelpDesk(
  "WorkshopHelpDesk",
  productionHelpLimits
);
