import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import {
  DeliveryDeadLetter,
  DeliveryOutcome,
  DeliveryState,
} from "@rat-stack/core/delivery-ledger";
import { Effect, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient } from "effect/http";

import DeliveryReplayWorker from "./fixtures/delivery-replay-worker.js";
import { localServices } from "./fixtures/flag-ledger-client.js";
import { durableObjectStorage } from "./fixtures/local-storage.js";
import { deployScratch } from "./fixtures/scratch-deploy.js";

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `delivery_replay_${process.pid}`,
});

const Snapshot = Schema.Struct({
  effects: Schema.Int,
  generation: Schema.Int,
  state: DeliveryState,
});

test.provider(
  "workerd commits the recipient effect with its receipt and keeps exhaustion terminal across restarts",
  (stack) =>
    Effect.gen(function* proof() {
      const worker = yield* deployScratch(stack, DeliveryReplayWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const random = yield* SecureRandom.SecureRandom;
      const id = yield* random.uuidV4();

      const call = Effect.fnUntraced(function* call(
        query: string,
        status = 200,
        owner = id
      ) {
        const response = yield* HttpClient.get(
          new URL(`/${owner}?${query}`, url)
        );

        const text = yield* response.text;
        expect(response.status, query).toBe(status);

        return text;
      });

      const inspect = (key = id, owner = id) =>
        call(`key=${key}`, 200, owner).pipe(
          Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Snapshot)))
        );

      const apply = (attempt: number, key = id) =>
        call(`attempt=${attempt}&key=${key}`).pipe(
          Effect.flatMap(
            Schema.decodeEffect(Schema.fromJsonString(DeliveryOutcome))
          )
        );

      const close = (attempts: number, key = id) =>
        call(`close=${attempts}&key=${key}`).pipe(
          Effect.flatMap(
            Schema.decodeEffect(Schema.fromJsonString(DeliveryDeadLetter))
          )
        );

      yield* call("attempt=1&loseAck", 504);
      const first = yield* inspect();
      expect(first.effects).toBe(1);
      const receipt = yield* Effect.fromNullishOr(first.state.receipt);
      expect(receipt).toMatchObject({
        key: id,
        attempt: 1,
        resultRef: "result-1",
      });
      yield* call("restart", 503);
      const restarted = yield* inspect();
      expect(restarted.generation).toBeGreaterThan(first.generation);
      expect(restarted.state).toEqual(first.state);

      for (const attempt of [2, 3, 4, 5, 6]) {
        expect(yield* apply(attempt)).toEqual(
          DeliveryOutcome.cases.Replayed.make({ receipt })
        );
      }

      expect((yield* inspect()).effects).toBe(1);

      const deadLetter = yield* close(5);
      expect(deadLetter).toMatchObject({
        key: id,
        attempts: 5,
        reason: "unconfirmed",
        remoteEffect: "applied",
      });
      yield* call("restart", 503);
      expect(yield* apply(1)).toEqual(
        DeliveryOutcome.cases.DeadLettered.make({ deadLetter })
      );
      expect(yield* close(2)).toEqual(deadLetter);
      expect(yield* inspect()).toMatchObject({
        effects: 1,
        state: { receipt, deadLetter },
      });

      const exhausted = yield* apply(6, "dropped");
      expect(exhausted._tag).toBe("DeadLettered");
      expect(exhausted).toMatchObject({
        deadLetter: {
          key: "dropped",
          attempts: 5,
          remoteEffect: "not-applied",
        },
      });
      const remote = yield* random.uuidV4();
      yield* call("attempt=5&key=unconfirmed&loseAck", 504, remote);
      const recipient = yield* inspect("unconfirmed", remote);
      expect(recipient.effects).toBe(1);
      const uncertain = yield* close(5, "unconfirmed");
      expect(uncertain).toMatchObject({
        key: "unconfirmed",
        remoteEffect: "unknown",
      });
      const beforeRestart = yield* inspect("unconfirmed");
      yield* call("restart", 503);
      const afterRestart = yield* inspect("unconfirmed");
      expect(afterRestart.generation).toBeGreaterThan(beforeRestart.generation);
      expect(afterRestart.state).toEqual({
        receipt: null,
        deadLetter: uncertain,
      });
      expect(yield* close(2, "unconfirmed")).toEqual(uncertain);
      expect(yield* apply(1, "unconfirmed")).toEqual(
        DeliveryOutcome.cases.DeadLettered.make({ deadLetter: uncertain })
      );
      expect(yield* apply(1, "dropped")).toEqual(exhausted);
      expect((yield* inspect("dropped")).effects).toBe(1);

      const storage = yield* durableObjectStorage(
        "DeliveryRecipient",
        `delivery-ledger:${id}`
      );

      yield* Effect.gen(function* rejectReceipt() {
        yield* storage.rejectReceipt;
        yield* call("attempt=1&key=rollback", 503);
      }).pipe(Effect.scoped);
      expect(yield* storage.keys("delivery-ledger:rollback")).toEqual([]);
      expect(yield* storage.object("effects", Schema.Int)).toBe(1);
      expect(yield* inspect("rollback")).toMatchObject({
        effects: 1,
        state: { receipt: null, deadLetter: null },
      });

      const recovered = yield* Effect.all(
        [apply(1, "rollback"), apply(1, "rollback")],
        { concurrency: 2 }
      );

      expect(recovered.map((result) => result._tag).toSorted()).toEqual([
        "Applied",
        "Replayed",
      ]);
      const committed = yield* inspect("rollback");
      expect(committed.effects).toBe(2);
      expect(committed.state.receipt).toMatchObject({ resultRef: "result-2" });

      for (const result of recovered) {
        expect(result).toMatchObject({ receipt: committed.state.receipt });
      }

      const bypass = yield* apply(2, "new-key-on-retry");
      expect(bypass._tag).toBe("Applied");
      expect((yield* inspect()).effects).toBe(3);
    }).pipe(Effect.scoped, Effect.provide(localServices))
);
