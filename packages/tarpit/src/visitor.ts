import { Bytes, Context, Effect, Layer, Option, Ref } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";

import { visitorNetwork } from "./ip.ts";
import { signFor } from "./key.ts";

export type VisitorSaltMode = "key-derived" | "random-daily";

const SALT_BYTES = 32;

const VISITOR_BYTES = 12;

const encoder = new TextEncoder();

export class DailyVisitorSalt extends Context.Service<
  DailyVisitorSalt,
  {
    readonly forDay: (day: number) => Effect.Effect<Uint8Array>;
    readonly mode: VisitorSaltMode;
  }
>()("@rat-stack/tarpit/visitor/DailyVisitorSalt") {
  static readonly randomDaily = Layer.effect(
    DailyVisitorSalt,
    Effect.gen(function* makeRandomDailySalt() {
      const random = yield* SecureRandom.SecureRandom;
      const held = yield* Ref.make({ bytes: new Uint8Array(), day: -1 });

      const forDay = Effect.fnUntraced(function* forDay(day: number) {
        const fresh = yield* random.randomBytes(SALT_BYTES);

        return yield* Ref.modify(held, (current) => {
          if (day === current.day) {
            return [Uint8Array.from(current.bytes), current];
          }

          if (day < current.day) {
            return [fresh, current];
          }

          current.bytes.fill(0);

          return [fresh, { bytes: Uint8Array.from(fresh), day }];
        });
      });

      return DailyVisitorSalt.of({ forDay, mode: "random-daily" });
    })
  );

  static readonly keyDerived = Layer.succeed(
    DailyVisitorSalt,
    DailyVisitorSalt.of({
      forDay: Effect.fnUntraced(function* forDay(_day) {
        return yield* Effect.succeed(new Uint8Array());
      }),
      mode: "key-derived",
    })
  );
}

export const visitorHash = Effect.fnUntraced(function* visitorHash(
  address: Option.Option<string>,
  day: number
) {
  const network = address.pipe(Option.flatMap(visitorNetwork));

  if (Option.isNone(network)) {
    return Option.none<string>();
  }

  const salts = yield* DailyVisitorSalt;
  const salt = yield* salts.forDay(day);

  const tag = yield* signFor(
    "visitor",
    Bytes.concat([
      encoder.encode(`${salts.mode}:${day}:${network.value}\0`),
      salt,
    ])
  );

  return Option.some(Hex.encode(tag.slice(0, VISITOR_BYTES)));
});
