import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Redacted, Ref, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";

import { bitsBytes, numberBits } from "../src/bits.ts";
import { findCanaries, mintCanary } from "../src/canary.ts";
import { TarpitVectors, runTarpitVectors } from "../src/conformance.ts";
import type { TarpitFixture, TarpitVectorAdapter } from "../src/conformance.ts";
import { FakeLedger, fakePorts } from "../src/fake.ts";
import { CanaryHmacKey } from "../src/key.ts";
import { mountTarpit } from "../src/tarpit.ts";
import vectors from "../vectors/tarpit.v1.json" with { type: "json" };

const decodeVectors = Schema.decodeUnknownEffect(TarpitVectors, {
  onExcessProperty: "error",
});

const DRAW_SCALE = 2 ** 23;

const nonceRandom = (nonce: number) =>
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((size) =>
      size === 7
        ? bitsBytes(numberBits(nonce * DRAW_SCALE, 56))
        : new Uint8Array(size).fill(7)
    )
  );

const openAdapter = Effect.fnUntraced(function* openAdapter({
  keyHex,
  nonce,
}: TarpitFixture) {
  const ports = yield* Layer.build(
    Layer.fresh(
      Layer.merge(
        fakePorts({ random: nonceRandom(nonce) }),
        Layer.orDie(CanaryHmacKey.fromHex(Redacted.make(keyHex)))
      )
    )
  );

  const ledger = Context.get(ports, FakeLedger);

  return {
    exchange: Effect.fnUntraced(
      function* exchange(stage, request, client) {
        const { handle } = yield* mountTarpit({
          routes: { exact: [], prefixes: [] },
          stage,
        });

        const reply = yield* handle(request, client);

        if (Option.isSome(reply)) {
          yield* reply.value.background;
        }

        const { hits } = yield* Ref.get(ledger);

        return {
          hit: Option.fromUndefinedOr(hits.at(-1)),
          reply: reply.pipe(Option.map(({ response }) => response)),
        };
      },
      Effect.provide(ports),
      Effect.orDie
    ),
    mint: Effect.fnUntraced(
      function* mint(canary) {
        return yield* mintCanary(canary);
      },
      Effect.provide(ports),
      Effect.orDie
    ),
    read: Effect.fnUntraced(
      function* read(text) {
        return Option.fromUndefinedOr((yield* findCanaries([text]))[0]);
      },
      Effect.provide(ports),
      Effect.orDie
    ),
  } satisfies TarpitVectorAdapter<never, never>;
});

const failing = (
  results: readonly {
    readonly failures: readonly string[];
    readonly id: string;
  }[]
) => results.filter(({ failures }) => failures.length > 0);

it.layer(NodeServices.layer)("tarpit conformance", (test) => {
  test.effect("the package passes every published vector", () =>
    Effect.gen(function* packageConformance() {
      const suite = yield* decodeVectors(vectors);
      const results = yield* runTarpitVectors(suite, openAdapter);

      expect(results.map(({ id }) => id)).toEqual(
        suite.cases.map(({ id }) => id)
      );
      expect(failing(results)).toEqual([]);
    })
  );

  test.effect(
    "names the vectors broken by a tarpit that trusts everyone and forgets its guard headers",
    () =>
      Effect.gen(function* faultyTarpit() {
        const suite = yield* decodeVectors(vectors);

        const results = yield* runTarpitVectors(
          suite,
          Effect.fnUntraced(function* openFaulty(fixture) {
            const adapter = yield* openAdapter(fixture);

            return {
              ...adapter,
              exchange: Effect.fnUntraced(
                function* exchange(stage, request, client) {
                  const seen = yield* adapter.exchange(stage, request, {
                    ...client,
                    address: Option.none(),
                    addressTrust: "trusted",
                    forwarded: [],
                  });

                  if (
                    new URL(request.url).pathname === "/.git/HEAD" &&
                    Option.isSome(seen.reply)
                  ) {
                    seen.reply.value.headers.delete("x-robots-tag");
                  }

                  return seen;
                }
              ),
              read: Effect.fnUntraced(function* read(text) {
                return yield* adapter.read(
                  text.startsWith("rly") ? `ops${text.slice(3)}` : text
                );
              }),
            } satisfies TarpitVectorAdapter<never, never>;
          })
        );

        expect(failing(results)).toEqual([
          { failures: ["canary"], id: "refuse-swapped-prefix" },
          { failures: ["x-robots-tag"], id: "git-head" },
          {
            failures: ["status", "hit"],
            id: "crawler-google-v4",
          },
          {
            failures: ["status", "hit"],
            id: "crawler-google-v6",
          },
          { failures: ["status", "hit"], id: "crawler-bing" },
          { failures: ["status", "hit"], id: "crawler-forwarded" },
          { failures: ["hit"], id: "untrusted-address-is-labelled" },
        ]);
      })
  );
});

it("the published key is synthetic", () => {
  expect(vectors.fixture.keyHex).toBe(
    Hex.encode(Uint8Array.from({ length: 32 }, (_, index) => index))
  );
});
