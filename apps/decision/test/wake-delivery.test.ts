import { expect, it } from "@effect/vitest";
import { DecisionId } from "@rat-stack/decision-domain/values";
import { WakeDelivery } from "@rat-stack/decision-domain/wake-delivery.external";
import { wakeOf } from "@rat-stack/decision-domain/wake-schedule";
import { Effect, Exit, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { wakeDeliveryFor } from "../src/webhook-wake-delivery.ts";
import { tokens } from "./harness.ts";
import { expectedSignature, openWakeReceiver } from "./wake-receiver.ts";

const wake = wakeOf({
  cardId: DecisionId.make("card-1"),
  submissionKey: "tap-1",
  executableAt: 10_000,
});

const deliver = Effect.fnUntraced(function* deliver(url: string) {
  const delivery = yield* WakeDelivery.pipe(
    Effect.provide(
      wakeDeliveryFor(Option.some({ url, secret: Redacted.make(tokens.wake) }))
    )
  );

  return yield* Effect.exit(delivery.wake(wake));
});

it.effect("posts one wake that its receiver can verify", () =>
  Effect.gen(function* signedWake() {
    yield* TestClock.setTime(12_345);
    const { received, url } = yield* openWakeReceiver();
    expect(Exit.isSuccess(yield* deliver(url))).toBe(true);
    expect(received).toHaveLength(1);
    const [post] = received;

    if (post === undefined) {
      return yield* Effect.die("No wake arrived");
    }

    expect(post.headers["decision-timestamp"]).toBe("12345");
    expect(post.headers["decision-wake-id"]).toBe("card-1/tap-1");
    expect(post.headers["decision-signature"]).toBe(expectedSignature(post));
    expect(JSON.parse(post.body)).toEqual(wake);
    expect(JSON.stringify(post)).not.toContain(tokens.wake);

    return yield* Effect.void;
  }).pipe(Effect.scoped)
);

for (const status of [302, 401, 500]) {
  it.effect(
    `fails the delivery on ${String(status)} so the model retries`,
    () =>
      Effect.gen(function* refusedWake() {
        const { received, url } = yield* openWakeReceiver(() => status);
        expect(Exit.isFailure(yield* deliver(url))).toBe(true);
        expect(received).toHaveLength(1);
      }).pipe(Effect.scoped)
  );
}

it.effect("does nothing when no receiver is set", () =>
  Effect.gen(function* quiet() {
    const delivery = yield* WakeDelivery.pipe(
      Effect.provide(wakeDeliveryFor(Option.none()))
    );

    expect(Exit.isSuccess(yield* Effect.exit(delivery.wake(wake)))).toBe(true);
  })
);
