import { expect, it } from "@effect/vitest";
import { JoinRetentionBackfill } from "@rat-stack/core/join-interest";
import { Effect, Layer, Redacted, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";

import { remoteJoinRetentionBackfillLayer } from "../scripts/retention-backfill-client.js";

const fetch: typeof globalThis.fetch = () =>
  Promise.resolve(new Response("unavailable", { status: 503 }));

it.effect(
  "the backfill client opens no span when called directly under a live tracer",
  () =>
    Effect.gen(function* directBackfill() {
      const spans: string[] = [];

      const backfill = yield* JoinRetentionBackfill.pipe(
        Effect.provide(
          remoteJoinRetentionBackfillLayer(
            "https://ratstack.sh",
            Redacted.make("synthetic-operator-token")
          ).pipe(Layer.provide(FetchHttpClient.layer))
        )
      );

      yield* backfill.run(true).pipe(
        Effect.flip,
        Effect.provideService(FetchHttpClient.Fetch, fetch),
        Effect.provideService(
          Tracer.Tracer,
          Tracer.make({
            span: (options) => {
              spans.push(options.name);

              return new Tracer.NativeSpan(options);
            },
          })
        )
      );

      expect(spans).toEqual([]);
    })
);
