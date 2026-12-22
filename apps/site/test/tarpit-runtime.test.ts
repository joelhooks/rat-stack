import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { deployScratch } from "../../../packages/spec/test/fixtures/scratch-deploy.js";
import TarpitWorker from "./fixtures/tarpit-worker.js";

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `site_tarpit_runtime_${process.pid}`,
});

const Hit = Schema.StructWithRest(
  Schema.Struct({
    decoy: Schema.String,
    visitor: Schema.String.check(Schema.isPattern(/^[\da-f]{24}$/u)),
  }),
  [Schema.Record(Schema.String, Schema.Json)]
);

const Hits = Schema.Array(Hit);

const visitorAddress = "203.0.113.9";

const probes = [
  ["GET", "/.git/HEAD"],
  ["GET", "/.git/config"],
  ["GET", "/.git/logs/HEAD"],
  ["GET", "/.git/refs/heads/main"],
  ["GET", "/.env"],
  ["GET", "/.env.local"],
  ["GET", "/.env.production"],
  ["GET", "/terraform.tfstate"],
  ["GET", "/v1/sys/seal-status"],
  ["POST", "/v1/sys/unseal"],
  ["GET", "/internal/archive"],
] as const;

test.provider(
  "the site records every probe, answers each with an empty 404 and keeps its own /mcp",
  (stack) =>
    Effect.gen(function* observeProbes() {
      const worker = yield* deployScratch(stack, TarpitWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const send = Effect.fnUntraced(function* send(
        method: "GET" | "POST",
        path: string
      ) {
        const response = yield* HttpClientRequest.make(method)(
          new URL(path, url)
        ).pipe(
          HttpClientRequest.setHeader("cf-connecting-ip", visitorAddress),
          HttpClient.execute
        );

        return [response.status, yield* response.text] as const;
      });

      for (const [method, path] of probes) {
        expect(yield* send(method, path), path).toEqual([404, ""]);
      }

      for (const [method, path] of [
        ["GET", "/"],
        ["POST", "/mcp"],
      ] as const) {
        expect(yield* send(method, path)).toEqual([200, `site ${path}`]);
      }

      const hits = yield* HttpClient.get(new URL("/fixture/hits", url)).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Hits)),
        Effect.repeat({
          schedule: Schedule.spaced("25 millis"),
          until: (rows) => rows.length >= probes.length,
        })
      );

      expect(hits.map(({ decoy }) => decoy).toSorted()).toEqual(
        probes.map(([, path]) => path).toSorted()
      );

      for (const hit of hits) {
        expect(hit).toMatchObject({
          address_trust: "trusted",
          outcome: "observed",
          planted_kind: null,
          stage: "observe",
          visitor_salt: "random-daily",
        });
      }

      expect(JSON.stringify(hits)).not.toContain(visitorAddress);
    })
);
