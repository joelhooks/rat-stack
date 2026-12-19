import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import {
  DeliveryDeadLetter,
  DeliveryOutcome,
  DeliveryState,
} from "@rat-stack/core/delivery-ledger";
import {
  shrinkFailingPrefix,
  spockLayer,
  TraceChecker,
  TraceGenerator,
} from "@rat-stack/spec";
import type { GeneratedTrace } from "@rat-stack/spec";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpClient } from "effect/http";

import { durableObjectStorage } from "../../../packages/spec/test/fixtures/local-storage.js";
import { localServices } from "../../../packages/spec/test/fixtures/runtime-services.js";
import { deployScratch } from "../../../packages/spec/test/fixtures/scratch-deploy.js";
import DeliveryReplayWorker from "./fixtures/delivery-replay-worker.js";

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

const remoteEffects = {
  applied: "Applied",
  "not-applied": "NotApplied",
  unknown: "Unknown",
};

const observe = ({ effects, state }: typeof Snapshot.Type, key: string) => ({
  effects,
  ledger: state.receipt === null ? [] : [state.receipt.key === key ? 1 : 2],
});

const recipientClient = Effect.fnUntraced(function* recipientClient(
  url: string
) {
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4();

  const call = Effect.fnUntraced(function* call(
    query: string,
    status = 200,
    owner = id
  ) {
    const response = yield* HttpClient.get(new URL(`/${owner}?${query}`, url));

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

  const close = (
    attempts: number,
    key = id,
    remoteEffect: "unknown" | "not-applied" = "unknown"
  ) =>
    call(`close=${attempts}&key=${key}&remoteEffect=${remoteEffect}`).pipe(
      Effect.flatMap(
        Schema.decodeEffect(Schema.fromJsonString(DeliveryDeadLetter))
      )
    );

  const remote = yield* random.uuidV4();

  return { apply, call, close, id, inspect, remote };
});

const specification = Effect.gen(function* specification() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* files.readFileString(
    path.resolve(
      import.meta.dirname,
      "../../../packages/core/spec/DeliveryReplay.spock"
    )
  );
});

const ndjson = (events: readonly object[]) =>
  events.map((event) => JSON.stringify(event)).join("\n");

const traceRecipient = Effect.fnUntraced(function* traceRecipient(
  lines: readonly object[]
) {
  const spec = yield* specification;
  const trace = ndjson(lines);

  return yield* TraceChecker.use((checker) =>
    checker.trace({
      budget: "20 seconds",
      model: "recipient",
      module: "DeliveryReplay",
      spec,
      trace,
    })
  );
});

test.provider(
  "workerd commits the recipient effect with its receipt and keeps exhaustion terminal across restarts",
  (stack) =>
    Effect.gen(function* proof() {
      const worker = yield* deployScratch(stack, DeliveryReplayWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const { apply, call, close, id, inspect, remote } =
        yield* recipientClient(url);

      const initial = yield* inspect();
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

      expect(yield* apply(2)).toEqual(
        DeliveryOutcome.cases.Replayed.make({ receipt })
      );
      const replayed = yield* inspect();

      const replayTrace = (effects: number) =>
        traceRecipient([
          { state: observe(initial, id) },
          {
            action: "apply",
            state: { ...observe(first, id), attempts: receipt.attempt },
          },
          { action: "lose_ack", state: observe(first, id) },
          { action: "crash_recipient", state: { recipient_up: false } },
          { action: "recover_recipient", state: observe(restarted, id) },
          {
            action: "apply",
            state: { ...observe(replayed, id), attempts: 2, effects },
          },
        ]);

      expect(yield* replayTrace(replayed.effects)).toMatchObject({
        kind: "matched",
        matched: 6,
      });
      const planted = yield* replayTrace(replayed.effects + 1);

      expect(planted).toMatchObject({ kind: "diverged", line: 6, matched: 5 });
      expect(planted.kind === "diverged" && planted.summary).toContain(
        "effects: observed 2, expected 1"
      );

      for (const attempt of [3, 4, 5, 6]) {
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

      const open = yield* inspect("unconfirmed");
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
      const closed = yield* Effect.fromNullishOr(afterRestart.state.deadLetter);

      const uncertainTrace = yield* traceRecipient([
        { state: { ledger: observe(open, "unconfirmed").ledger } },
        {
          action: "unconfirmed",
          state: {
            attempts: uncertain.attempts,
            external_effects: recipient.effects,
            ledger: observe(beforeRestart, "unconfirmed").ledger,
            remote_effect: remoteEffects[uncertain.remoteEffect],
          },
        },
        { action: "crash_sender", state: { sender_up: false } },
        {
          action: "recover_sender",
          state: {
            ledger: observe(afterRestart, "unconfirmed").ledger,
            remote_effect: remoteEffects[closed.remoteEffect],
            attempts: closed.attempts,
          },
        },
      ]);

      expect(uncertainTrace).toMatchObject({ kind: "matched", matched: 4 });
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
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(localServices, spockLayer))
    )
);

const failures = new Set([
  "State::lose_ack",
  "State::timeout",
  "State::drop_packet",
  "State::unconfirmed",
]);

const replay = Effect.fnUntraced(function* replay(
  url: string,
  { events }: GeneratedTrace
) {
  const { apply, call, close, id, inspect, remote } =
    yield* recipientClient(url);

  let attempts = 0;
  let generation = 0;
  let online = true;
  let external = 0;
  let uncertain = false;
  let pendingClose = false;

  const step = Effect.fnUntraced(function* step(
    { action, args }: GeneratedTrace["events"][number],
    index: number
  ) {
    if (action === "State::send") {
      attempts += 1;
    }

    if (action === "State::crash_recipient") {
      yield* call("restart", 503);
      online = false;
    }

    if (action === "State::recover_recipient") {
      online = true;
    }

    if (action === "State::unconfirmed") {
      yield* call(`attempt=${attempts}&key=${id}&loseAck`, 504, remote);
      uncertain = true;
      external = (yield* inspect(id, remote)).effects;
    }

    if (attempts === 5 && failures.has(action)) {
      pendingClose = true;
    }

    if (!online) {
      return {
        action,
        args,
        state: { recipient_up: false, external_effects: external },
      };
    }

    if (action === "State::apply" || action === "State::apply_copy") {
      const attempt =
        action === "State::apply"
          ? attempts
          : yield* Schema.decodeUnknownEffect(Schema.Natural)(args?.[0]);

      yield* events[index + 1]?.action === "State::lose_ack"
        ? call(`attempt=${attempt}&key=${id}&loseAck`, 504)
        : apply(attempt);
    }

    if (pendingClose) {
      yield* close(attempts, id, uncertain ? "unknown" : "not-applied");
      pendingClose = false;
    }

    const observed = yield* inspect();

    if (action === "State::recover_recipient") {
      expect(observed.generation).toBeGreaterThan(generation);
    }

    ({ generation } = observed);
    const { deadLetter } = observed.state;

    return {
      action,
      args,
      state: {
        recipient_up: true,
        ...observe(observed, id),
        external_effects: external,
        remote_effect:
          deadLetter === null ? "Open" : remoteEffects[deadLetter.remoteEffect],
      },
    };
  });

  return yield* Effect.forEach(events, step, { concurrency: 1 });
});

test.provider(
  "workerd keeps receipts through generated delivery schedules and detects a forgotten receipt on recovery",
  (stack) =>
    Effect.gen(function* fuzz() {
      const worker = yield* deployScratch(stack, DeliveryReplayWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const spec = yield* specification;

      const run = {
        module: "DeliveryReplay",
        model: "safe",
        budget: "20 seconds",
        spec,
      } as const;

      const generator = yield* TraceGenerator;
      const checker = yield* TraceChecker;

      for (const firstFailure of ["drop_packet", "unconfirmed"]) {
        const send = { action: "State::send", state: {} };
        const drop = { action: "State::drop_packet", state: {} };

        const observations = yield* replay(url, {
          events: [
            { action: "State::init", state: {} },
            send,
            { action: `State::${firstFailure}`, state: {} },
            send,
            drop,
            send,
            drop,
            send,
            drop,
            { action: "State::crash_recipient", state: {} },
            send,
            drop,
            { action: "State::recover_recipient", state: {} },
          ],
        });

        expect(observations.at(-1)?.state).toMatchObject({
          remote_effect:
            firstFailure === "unconfirmed" ? "Unknown" : "NotApplied",
        });
        expect(
          yield* checker.trace({ ...run, trace: ndjson(observations) })
        ).toMatchObject({
          kind: "matched",
        });
      }

      const actions = new Set<string>();
      let planted = false;

      for (const options of [
        { strategy: "coverage", seed: 1 },
        { strategy: "random", seed: 22 },
      ] as const) {
        const generated = yield* generator.generate({
          ...run,
          ...options,
          count: 3,
          steps: 24,
        });

        if (generated.kind === "notChecked") {
          expect.fail(generated.reason);
        }

        expect(generated.traces).toHaveLength(3);

        for (const schedule of generated.traces) {
          const observations = yield* replay(url, schedule);

          for (const event of observations) {
            actions.add(event.action);
          }

          const recorded = { ...run, trace: ndjson(observations) };
          const result = yield* checker.trace(recorded);

          if (result.kind === "diverged") {
            const minimal = yield* shrinkFailingPrefix(recorded);
            expect.fail(JSON.stringify({ ...options, minimal }));
          }

          expect(result, JSON.stringify(options)).toMatchObject({
            kind: "matched",
            matched: observations.length,
          });

          const recovery = observations.findIndex(
            ({ action, state }) =>
              action === "State::recover_recipient" &&
              "ledger" in state &&
              state.ledger.length === 1
          );

          if (
            !planted &&
            recovery !== -1 &&
            recovery < observations.length - 1
          ) {
            const faulty = observations.map((event, index) =>
              index === recovery
                ? { ...event, state: { ...event.state, ledger: [] } }
                : event
            );

            const broken = { ...run, trace: ndjson(faulty) };

            const divergence = {
              kind: "diverged",
              line: recovery + 1,
              summary: "ledger: observed [], expected [1]",
            };

            expect(yield* checker.trace(broken)).toMatchObject(divergence);
            expect(yield* shrinkFailingPrefix(broken)).toMatchObject({
              ...divergence,
              originalLength: observations.length,
              shrunkLength: recovery + 1,
              trace: ndjson(faulty.slice(0, recovery + 1)),
            });
            planted = true;
          }
        }
      }

      expect(planted).toBe(true);
      expect(actions).toEqual(
        new Set([
          ...failures,
          "State::init",
          "State::send",
          "State::duplicate",
          "State::apply",
          "State::apply_copy",
          "State::ack",
          "State::crash_recipient",
          "State::recover_recipient",
          "State::crash_sender",
          "State::recover_sender",
        ])
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(localServices, spockLayer))
    )
);
