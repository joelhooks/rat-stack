import type { IntakeEvents } from "@rat-stack/core/intake";
import type { SubscriberIntake } from "@rat-stack/core/interest";
import {
  IntakeSweep,
  JoinDeliveryDeadline,
} from "@rat-stack/core/join-interest";
import type { JoinContactStore } from "@rat-stack/core/join-interest";
import { Duration, Effect, Layer, Option } from "effect";
import type { Context } from "effect";

import type { AgentSignupOptions } from "./join-layer.js";

export const SWEEP_PENDING_INTAKE_CRON = "*/5 * * * *";

export const sweepPendingIntake = Effect.fn("sweepPendingIntake")(
  function* sweepPendingIntake(
    ids: () => Effect.Effect<readonly string[]>,
    sweeper: IntakeSweep["Service"]
  ) {
    const pending = yield* ids();

    if (pending.length === 0) {
      return;
    }

    const counts = yield* sweeper.sweep(pending);

    yield* Effect.logInfo("intake sweep", counts);
  },
  Effect.catchCause(() =>
    Effect.logWarning("intake sweep stopped; the next run retries it")
  )
);

export const deliveryDeadlineLayer = (seconds: Option.Option<number>) =>
  Option.match(seconds, {
    onNone: () => Layer.empty,
    onSome: (value) =>
      Layer.succeed(JoinDeliveryDeadline, Duration.seconds(value)),
  });

export const scheduleIntakeSweep = Effect.fnUntraced(
  function* scheduleIntakeSweep(
    options: AgentSignupOptions | undefined,
    services:
      | Context.Context<JoinContactStore | IntakeEvents | SubscriberIntake>
      | undefined
  ) {
    if (options?.sweep === undefined || services === undefined) {
      return;
    }

    const sweeper = yield* IntakeSweep.pipe(
      Effect.provide(
        IntakeSweep.layer.pipe(Layer.provide(Layer.succeedContext(services)))
      )
    );

    yield* options.sweep.schedule(
      sweepPendingIntake(options.sweep.ids, sweeper)
    );
  }
);
