import { make } from "@alchemy.run/domain/InMemory";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";

import {
  contactVaultMemory,
  emptyVaultRows,
} from "../src/Contact/ContactVaultMemory.ts";
import { Intake } from "../src/Intake.context.ts";
import { Operator } from "../src/Operator.context.ts";
import {
  ContactDigest,
  Kid,
  PersonKey,
  RequestId,
  SecretDigest,
} from "../src/Shelf/SwagValues.ts";
import { Swag, SwagHandlers } from "../src/Swag.model.ts";
import { swagWallMemory } from "../src/Wall/SwagWallMemory.ts";
import type { StoredWallRow } from "../src/Wall/SwagWallStore.ts";

export const epoch = 1_767_225_600_000;

export const hour = 3_600_000;

const followingClock = (clock: { readonly now: number }) =>
  Layer.effect(
    Clock.Clock,
    Effect.gen(function* followTheWorldClock() {
      const base = yield* Clock.Clock;

      return {
        currentTimeMillisUnsafe: () => clock.now,
        currentTimeMillis: Effect.sync(() => clock.now),
        currentTimeNanosUnsafe: () => BigInt(clock.now) * 1_000_000n,
        currentTimeNanos: Effect.sync(() => BigInt(clock.now) * 1_000_000n),
        monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
        monotonicTimeNanos: base.monotonicTimeNanos,
        sleep: (duration) => base.sleep(duration),
      } satisfies Clock.Clock;
    })
  );

export const makeSwagWorld = () => {
  const clock = { now: epoch };
  const rows = emptyVaultRows();
  const wall = new Map<string, StoredWallRow>();
  const { control, layer } = make({ manual: true, now: () => clock.now });

  return {
    clock,
    control,
    rows,
    wall,
    layer: Swag.layer(SwagHandlers).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          layer,
          contactVaultMemory(rows),
          swagWallMemory(wall),
          followingClock(clock)
        )
      )
    ),
  };
};

export const freshSwagLayer = Layer.unwrap(
  Effect.sync(() => makeSwagWorld().layer)
);

export const asOperatorAndIntake = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(Operator, { authenticated: true }),
    Effect.provideService(Intake, { authenticated: true })
  );

const hex = (prefix: string, index: number, length: number) =>
  `${prefix}${index.toString(16)}`.padStart(length, "0");

export const requestIdOf = (index: number) =>
  RequestId.make(`swag_${hex("", index, 32)}`);

export const personKeyOf = (kind: "a" | "b" | "e", index: number) =>
  PersonKey.make(hex(kind, index, 64));

export const secretOf = (index: number, right: boolean) =>
  SecretDigest.make(hex(right ? "c" : "d", index, 64));

export const contactDigestOf = (index: number) =>
  ContactDigest.make(hex("f", index, 64));

export const testKid = Kid.make("0123456789abcdef0123456789abcdef");

export const rejectionTag = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.match(effect, {
    onFailure: (error) =>
      Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
        ? error._tag
        : "untagged",
    onSuccess: () => "accepted",
  });
