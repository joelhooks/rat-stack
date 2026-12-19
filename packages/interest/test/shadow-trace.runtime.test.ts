import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { DeliveryOutcome } from "@rat-stack/core/delivery-ledger";
import { spockLayer, TraceChecker } from "@rat-stack/spec";
import { Stack } from "alchemy";
import { inMemoryState } from "alchemy/State";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient } from "effect/http";

import { durableObjectStorage } from "../../spec/test/fixtures/local-storage.js";
import { localServices } from "../../spec/test/fixtures/runtime-services.js";
import DeliveryReplayWorker from "./fixtures/delivery-replay-worker.js";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `shadow_trace_${process.pid}`,
});

const stack = Stack(
  "ShadowTrace",
  {
    providers: Cloudflare.providers(),
    state: inMemoryState(),
  },
  DeliveryReplayWorker.pipe(Effect.map((worker) => worker.url))
);

const workerUrl = beforeAll(
  deploy(stack).pipe(Effect.flatMap(Effect.fromNullishOr), Effect.orDie)
);

afterAll(destroy(stack));

const outcome = Schema.decodeEffect(Schema.fromJsonString(DeliveryOutcome));

const recipient = Effect.fnUntraced(function* recipient(url: string) {
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();

  const call = Effect.fnUntraced(function* call(query: string, status = 200) {
    const response = yield* HttpClient.get(new URL(`/${id}?${query}`, url));
    const body = yield* response.text;
    expect(response.status, query).toBe(status);

    return body;
  });

  const storage = durableObjectStorage(
    "DeliveryRecipient",
    `delivery-ledger:${id}`
  );

  return { call, storage };
});

test(
  "workerd retains the shadow ring across abort and detects a duplicate effect on replay",
  Effect.gen(function* proof() {
    const url = yield* workerUrl;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const spec = yield* fs.readFileString(
      path.resolve(import.meta.dirname, "../../core/spec/DeliveryReplay.spock")
    );

    const checker = yield* TraceChecker;

    for (const duplicate of [false, true]) {
      const { call, storage } = yield* recipient(url);
      const generation = Number(yield* call("begin&seq=0"));
      yield* call("shadow=on&attempt=1&seq=1&loseAck", 504);
      yield* call("restart&seq=4", 503);
      expect(Number(yield* call("begin&seq=5"))).toBeGreaterThan(generation);

      const replay = yield* outcome(
        yield* call(`shadow=on&attempt=2&seq=6${duplicate ? "&duplicate" : ""}`)
      );

      expect(replay._tag).toBe("Replayed");
      expect(replay).toMatchObject({
        receipt: { attempt: 1, resultRef: "result-1" },
      });
      const trace = yield* call("trace");

      const result = yield* checker.trace({
        budget: "20 seconds",
        model: "safe",
        module: "DeliveryReplay",
        spec,
        trace,
      });

      if (duplicate) {
        expect(result).toMatchObject({
          kind: "diverged",
          matched: 7,
          line: 8,
          summary: "effects: observed 2, expected 1",
        });
      } else {
        expect(result).toMatchObject({ kind: "matched", matched: 9 });
      }

      const db = yield* storage;
      expect(yield* db.object("effects", Schema.Int)).toBe(duplicate ? 2 : 1);
      yield* call("shadow=on&attempt=3&seq=9");
      expect(yield* db.keys("shadow-trace:")).toHaveLength(9);
      expect((yield* call("trace")).split("\n").slice(0, 6)).toEqual(
        trace.split("\n").slice(3)
      );
      yield* call("clear", 204);
      expect(yield* call("trace")).toBe("");
      expect(yield* db.keys("shadow-trace:")).toEqual([]);
    }
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(localServices, spockLayer)))
);

test(
  "a rejected shadow write or disabled recorder leaves one durable effect and a replayable receipt",
  Effect.gen(function* checkDelivery() {
    const url = yield* workerUrl;

    for (const mode of ["on&reject", "off"]) {
      const { call, storage } = yield* recipient(url);

      const applied = yield* outcome(
        yield* call(`shadow=${mode}&attempt=1&seq=0`)
      );

      if (!DeliveryOutcome.guards.Applied(applied)) {
        expect.fail("Expected a committed first delivery");
      }

      expect(applied).toMatchObject({
        receipt: { resultRef: "result-1" },
      });
      expect(yield* call("dropped")).toBe(mode === "off" ? "0" : "3");
      const db = yield* storage;
      expect(yield* db.keys("shadow-trace:")).toEqual([]);
      yield* call("restart", 503);
      expect(yield* outcome(yield* call("attempt=2"))).toEqual(
        DeliveryOutcome.cases.Replayed.make({ receipt: applied.receipt })
      );
      expect(yield* db.object("effects", Schema.Int)).toBe(1);
    }
  }).pipe(Effect.scoped, Effect.provide(localServices))
);
