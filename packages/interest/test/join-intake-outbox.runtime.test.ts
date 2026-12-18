import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { JoinOutbox, OUTBOX_KEY } from "@rat-stack/core/join-interest";
import { Effect, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient } from "effect/http";

import { durableObjectStorage } from "../../../packages/spec/test/fixtures/local-storage.js";
import {
  eventually,
  localServices,
} from "../../../packages/spec/test/fixtures/runtime-services.js";
import { deployScratch } from "../../../packages/spec/test/fixtures/scratch-deploy.js";
import JoinOutboxWorker from "./fixtures/join-outbox-worker.js";

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `join_outbox_${process.pid}`,
});

test.provider(
  "workerd commits contact decisions and recovers the monotonic index through failures and reordered acknowledgements",
  (stack) =>
    Effect.gen(function* proof() {
      const worker = yield* deployScratch(stack, JoinOutboxWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const random = yield* SecureRandom.SecureRandom;
      const root = yield* random.uuidV4();

      const call = Effect.fnUntraced(function* call(
        path: string,
        status = 200
      ) {
        const response = yield* HttpClient.get(new URL(`/${path}`, url));
        const body = yield* response.text;
        expect(response.status, path).toBe(status);

        return body;
      });

      const seed = Effect.fnUntraced(function* seed(id: string) {
        yield* call(`${id}?seed`);

        return yield* durableObjectStorage(
          "Interest",
          `intake-statement:${id}`
        );
      });

      const rollback = yield* seed(root);
      yield* Effect.gen(function* failSave() {
        yield* rollback.rejectOutbox;
        yield* call(root, 503);
      }).pipe(Effect.scoped);
      expect(yield* rollback.keys("join-")).toEqual([]);
      expect(yield* rollback.alarmPending).toBe(false);

      const index = yield* durableObjectStorage(
        "InterestIndex",
        `application:${root}`
      );

      const ids = call(`${root}?list`).pipe(
        Effect.flatMap(
          Schema.decodeEffect(
            Schema.fromJsonString(Schema.Array(Schema.String))
          )
        )
      );

      const mark = `z-${root}`;
      const clear = `y-${root}`;
      yield* call(`${root}?fill`);
      expect(yield* call(`${mark}?seq=2&wanted`)).toBe('"applied"');
      expect(yield* call(`${mark}?seq=1`)).toBe('"stale"');
      expect(yield* call(`${mark}?seq=2&wanted`)).toBe('"duplicate"');
      yield* call(`${mark}?seq=2`, 503);
      expect(yield* call(`${clear}?seq=2`)).toBe('"applied"');
      expect(yield* call(`${clear}?seq=1&wanted`)).toBe('"stale"');
      expect(yield* ids).toContain(mark);
      expect(yield* ids).not.toContain(clear);
      expect(
        (yield* index.keys(`pending-revision:a-${root}`)).length
      ).toBeGreaterThan(100);

      const row = yield* call(`${root}-barrier?barrier`).pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(JoinOutbox)))
      );

      expect(row).toEqual({ seq: 2, wanted: false, ackedSeq: 0 });

      const recover = `${root}-recover`;
      const expired = `${root}-expired`;
      const erased = `${root}-erased`;
      const live = yield* seed(recover);
      const short = yield* seed(expired);
      const removed = yield* seed(erased);

      const deadline = yield* Effect.gen(function* outage() {
        yield* index.rejectWrites;
        const end = Number(yield* call(recover));
        const first = yield* live.alarmAt;
        expect(first).toBeLessThan(end);
        yield* call(`${expired}?short`);
        yield* call(erased);
        yield* Effect.gen(function* rejectDelete() {
          yield* removed.rejectDeletes;
          yield* call(`${erased}?erase`, 503);
        }).pipe(Effect.scoped);
        expect(yield* removed.keys("join-")).toEqual(
          expect.arrayContaining([
            "join-contact",
            "join-erase-request",
            "join-erased",
          ])
        );
        expect(yield* removed.object(OUTBOX_KEY, JoinOutbox)).toMatchObject({
          wanted: true,
          ackedSeq: 0,
        });
        yield* call(`${erased}?erase`);
        expect(yield* removed.keys("join-")).not.toContain("join-contact");
        yield* eventually(
          short.keys("join-"),
          (keys) => !keys.includes("join-contact")
        );
        expect(yield* short.object(OUTBOX_KEY, JoinOutbox)).toEqual({
          seq: 2,
          wanted: false,
          ackedSeq: 0,
        });
        expect(yield* short.alarmPending).toBe(true);
        expect(yield* live.object(OUTBOX_KEY, JoinOutbox)).toEqual({
          seq: 1,
          wanted: true,
          ackedSeq: 0,
        });
        expect(yield* live.alarmAt).toBeGreaterThan(first ?? 0);
        expect(yield* removed.alarmPending).toBe(true);
        expect(yield* ids).not.toContain(recover);

        return end;
      }).pipe(Effect.scoped);

      for (const cell of [live, short, removed]) {
        yield* eventually(
          cell.object(OUTBOX_KEY, JoinOutbox),
          (value) => value.seq === value.ackedSeq
        );
      }

      expect(yield* live.alarmAt).toBe(deadline);
      expect(yield* short.alarmPending).toBe(false);
      expect(yield* removed.alarmPending).toBe(false);
      expect(yield* removed.keys("join-")).toContain("join-erase-request");
      expect(yield* ids).toEqual(expect.arrayContaining([recover, erased]));
      expect(yield* ids).not.toContain(expired);
    }).pipe(Effect.scoped, Effect.provide(localServices))
);
