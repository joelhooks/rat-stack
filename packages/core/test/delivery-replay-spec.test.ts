import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  makeBarrier,
  ProofChecker,
  replayTrace,
  SpecChecker,
  TraceChecker,
} from "@rat-stack/spec";
import type { Counterexample, TraceDriver } from "@rat-stack/spec";
import { Clock, Config, Effect, Fiber, FileSystem, Layer, Path } from "effect";
import type { Scope } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";

import {
  DeliveryLedger,
  makeMemoryDeliveryLedger,
  memoryDeliveryLedgerLayer,
} from "../src/delivery-ledger.js";
import type { DeliveryReceipt } from "../src/delivery-ledger.js";
import { ContactRefSchema } from "../src/intake-events.js";
import { JoinContactStore } from "../src/join-contact-store.js";
import {
  JoinDeliveryDeadline,
  runJoinDelivery,
} from "../src/join-delivery-machine.js";
import { protocolLayer } from "./fixtures/protocol-spec.js";
import { scriptedIntakeLayer } from "./fixtures/scripted-intake.js";

const module = "DeliveryReplay";

const submissionId = "1";

const maxAttempts = 5;

const cases = [
  ["MissingDedupe", "at_most_one_effect"],
  ["Duplicate", "at_most_one_effect"],
  ["ForgetLedger", "at_most_one_effect"],
  ["FreshKeyOnRetry", "stable_key_across_retries"],
  ["FreshKeyOnRetry", "at_most_one_effect"],
  ["SilentDrop", "no_silent_drop"],
  ["CoerceUnknown", "unknown_remote_effect_preserved"],
  ["LostAckOverwritesDeadLetter", "dead_letter_is_terminal"],
] as const;

type Fault = (typeof cases)[number][0];

const budget = "20 seconds";

const specification = Effect.gen(function* specification() {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  return yield* files.readFileString(
    path.resolve(import.meta.dirname, "../spec/DeliveryReplay.spock")
  );
});

const check = Effect.fnUntraced(function* check(
  model: Fault | "FreshKeyDuplicates" | "safe"
) {
  const spec = yield* specification;

  return yield* SpecChecker.use((checker) =>
    checker.check({ budget, model, module, spec })
  );
});

const hasSolver = ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
  spawner.exitCode(ChildProcess.make("z3", ["-version"]))
).pipe(Effect.isSuccess, Effect.provide(NodeServices.layer));

const traceRecipient = Effect.fnUntraced(function* traceRecipient(
  lines: readonly object[]
) {
  const spec = yield* specification;
  const trace = lines.map((line) => JSON.stringify(line)).join("\n");

  return yield* TraceChecker.use((checker) =>
    checker.trace({ budget, model: "recipient", module, spec, trace })
  );
});

const observedKeys = (receipt: typeof DeliveryReceipt.Type | null) =>
  receipt === null ? [] : [Number(receipt.key)];

const remoteEffects = {
  applied: "Applied",
  "not-applied": "NotApplied",
  unknown: "Unknown",
};

const makeRecipient = Effect.fnUntraced(function* makeRecipient(fault?: Fault) {
  let ledger = yield* DeliveryLedger;
  const deliveries: string[] = [];
  const receipts: string[] = [];
  let online = true;

  const receive = Effect.fnUntraced(function* receive(
    key: string,
    attempt: number
  ) {
    expect(online).toBe(true);

    const target =
      fault === "MissingDedupe" || fault === "Duplicate"
        ? yield* makeMemoryDeliveryLedger()
        : ledger;

    const outcome = yield* target
      .applyOnce({
        key,
        attempt,
        maxAttempts,
        effect: Effect.sync(() => {
          deliveries.push(key);

          return String(deliveries.length);
        }),
      })
      .pipe(Effect.orDie);

    receipts.push(outcome._tag);
  });

  const crash = () =>
    Effect.sync(() => {
      online = false;
    });

  const recover = Effect.fnUntraced(function* recover() {
    expect(online).toBe(false);

    if (fault === "ForgetLedger") {
      ledger = yield* makeMemoryDeliveryLedger();
    }

    online = true;
  });

  return { receive, deliveries, receipts, crash, recover };
});

const startAttempt = Effect.fnUntraced(function* startAttempt(
  receive: (key: string, attempt: number) => Effect.Effect<void>,
  keys: string[],
  fresh: boolean
) {
  const sent = yield* makeBarrier();
  const applied = yield* makeBarrier();

  const intake = scriptedIntakeLayer({
    agent: {
      submit: Effect.fnUntraced(function* submit(request) {
        expect(request.submissionId).toBe(submissionId);

        const key = fresh ? String(keys.length + 1) : request.submissionId;

        keys.push(key);
        yield* sent.arrive;
        yield* receive(key, keys.length);
        yield* applied.arrive;

        return { kind: "accepted" } as const;
      }),
    },
  });

  const fiber = yield* runJoinDelivery({ submissionId }).pipe(
    Effect.provide(intake),
    Effect.forkScoped
  );

  yield* Effect.raceFirst(
    sent.awaitArrival,
    Fiber.join(fiber).pipe(Effect.flatMap(Effect.die))
  );

  return {
    apply: sent.release.pipe(Effect.andThen(applied.awaitArrival)),
    ack: applied.release.pipe(Effect.andThen(Fiber.join(fiber))),
    timeout: TestClock.adjust(yield* JoinDeliveryDeadline).pipe(
      Effect.andThen(Fiber.join(fiber))
    ),
  };
});

const replay = Effect.fnUntraced(
  function* replay(
    trace: Counterexample["trace"],
    invariant: string,
    fault?: Fault
  ) {
    const contacts = yield* JoinContactStore;
    yield* contacts.save({
      agentRef: "agent",
      clientBucket: { ipHash: "ip", uaHash: "ua" },
      contactRef: ContactRefSchema.make("contact"),
      email: "replay@example.com",
      hold: false,
      pending: "delivery",
      score: 0,
      signals: [],
      state: "ready",
      submissionId,
      ticket: "ticket",
    });

    const recipient = yield* makeRecipient(fault);
    const ledger = yield* DeliveryLedger;
    const ledgerState = ledger.readState(submissionId).pipe(Effect.orDie);

    const keys: string[] = [];
    let confirmed = false;
    let uncertain = false;
    let copy: { key: string; attempt: number } | undefined;
    let lateAck = false;
    let active: Effect.Success<ReturnType<typeof startAttempt>> | undefined;

    const read = contacts.read(submissionId).pipe(Effect.orDie);

    const send = Effect.fnUntraced(function* send() {
      expect(confirmed).toBe(false);
      expect((yield* ledgerState).deadLetter).toBeNull();
      expect(active).toBeUndefined();
      active = yield* startAttempt(
        recipient.receive,
        keys,
        fault === "FreshKeyOnRetry"
      );
    });

    const expire = Effect.fnUntraced(function* expire() {
      if (!active) {
        return yield* Effect.die("No attempt awaiting a response");
      }

      expect(yield* active.timeout).toEqual({ kind: "retry", afterSeconds: 0 });
      active = undefined;
      expect(yield* read).toMatchObject({
        pending: "delivery",
        retryAt: yield* Clock.currentTimeMillis,
      });

      if (keys.length === maxAttempts) {
        if (fault !== "SilentDrop") {
          const exhaustion = {
            key: submissionId,
            attempts: keys.length,
            reason: "attempt-limit",
          };

          yield* ledger
            .recordDeadLetter(
              uncertain && fault !== "CoerceUnknown"
                ? exhaustion
                : { ...exhaustion, remoteEffect: "not-applied" }
            )
            .pipe(Effect.orDie);
        }

        yield* contacts.erase(submissionId);
      }

      return yield* Effect.void;
    });

    const acknowledge = Effect.fnUntraced(function* acknowledge() {
      if (active) {
        expect(yield* active.ack).toEqual({ kind: "accepted" });
        active = undefined;
        confirmed = true;

        return yield* Effect.void;
      }

      if (!lateAck) {
        return yield* Effect.die("No delayed acknowledgement");
      }

      if (
        fault === "LostAckOverwritesDeadLetter" ||
        (yield* ledgerState).deadLetter === null
      ) {
        confirmed = true;
      }

      return yield* Effect.void;
    });

    const phase = Effect.gen(function* phase() {
      if (confirmed) {
        return "Done";
      }

      if ((yield* ledgerState).deadLetter !== null) {
        return "DeadLetter";
      }

      if (active) {
        return "Waiting";
      }

      return (yield* read)?.pending === "delivery" ? "Pending" : "Dropped";
    });

    const driver: TraceDriver<
      {
        attempts: number;
        effects: number;
        phase: string;
        remoteEffect: string;
        keys: string | undefined;
      },
      never,
      JoinContactStore | Scope.Scope
    > = {
      actions: new Map([
        ["State::send", send],
        ["State::crash_recipient", recipient.crash],
        ["State::recover_recipient", recipient.recover],
        [
          "State::apply",
          () => active?.apply ?? Effect.die("No packet to deliver"),
        ],
        [
          "State::duplicate",
          () =>
            Effect.sync(() => {
              const key = keys.at(-1);
              copy =
                key === undefined ? undefined : { key, attempt: keys.length };
            }),
        ],
        [
          "State::apply_copy",
          () =>
            copy === undefined
              ? Effect.die("No duplicate packet")
              : recipient.receive(copy.key, copy.attempt),
        ],
        ["State::lose_ack", expire],
        ["State::drop_packet", expire],
        [
          "State::unconfirmed",
          () => {
            uncertain = true;

            return expire();
          },
        ],
        [
          "State::timeout",
          () => {
            lateAck = true;

            return expire();
          },
        ],
        ["State::ack", acknowledge],
      ]),
      observe: Effect.gen(function* observe() {
        const { deadLetter } = yield* ledgerState;

        return {
          attempts: keys.length,
          effects: recipient.deliveries.length,
          phase: JSON.stringify(yield* phase),
          remoteEffect: JSON.stringify(
            deadLetter === null
              ? "Open"
              : remoteEffects[deadLetter.remoteEffect]
          ),
          keys:
            invariant === "stable_key_across_retries"
              ? JSON.stringify([...new Set(keys.map(Number))])
              : undefined,
        };
      }),
      project: ({ state }) => ({
        attempts: Number(state.attempts),
        effects: Number(state.effects),
        phase: String(state.phase),
        remoteEffect: String(state.remote_effect),
        keys:
          invariant === "stable_key_across_retries" ? state.keys : undefined,
      }),
    };

    if (fault === undefined) {
      const divergence = yield* Effect.flip(replayTrace(trace, driver));
      expect(divergence._tag).toBe("TraceDivergence");
      expect(divergence).toMatchObject({ index: trace.length - 1 });
    } else {
      yield* replayTrace(trace, driver);
    }

    if (invariant === "at_most_one_effect") {
      expect(recipient.receipts).toEqual([
        "Applied",
        fault ? "Applied" : "Replayed",
      ]);
      expect(recipient.deliveries).toEqual(
        fault
          ? [submissionId, fault === "FreshKeyOnRetry" ? "2" : submissionId]
          : [submissionId]
      );
      yield* acknowledge();
      expect(yield* read).toBeUndefined();
    } else if (invariant === "stable_key_across_retries") {
      expect(keys).toEqual([submissionId, fault ? "2" : submissionId]);
      yield* expire();
    } else {
      expect(keys).toHaveLength(maxAttempts);

      if (!fault) {
        expect(yield* phase).toBe("DeadLetter");
        const { receipt, deadLetter } = yield* ledgerState;
        expect(deadLetter).toMatchObject({
          key: submissionId,
          attempts: maxAttempts,
          remoteEffect: new Map([
            ["dead_letter_is_terminal", "applied"],
            ["unknown_remote_effect_preserved", "unknown"],
            ["no_silent_drop", "not-applied"],
          ]).get(invariant),
        });
        expect(receipt !== null).toBe(invariant === "dead_letter_is_terminal");
      }

      expect(yield* read).toBeUndefined();
      expect(recipient.deliveries).toEqual(
        invariant === "dead_letter_is_terminal" ? [submissionId] : []
      );
    }
  },
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(
      JoinContactStore.testLayer,
      TestClock.layer(),
      memoryDeliveryLedgerLayer
    )
  )
);

it.layer(protocolLayer, {
  excludeTestServices: true,
})("delivery replay", (test) => {
  test.effect(
    "exhausts delivery and restart schedules with zero queued states",
    () =>
      Effect.gen(function* safety() {
        expect(yield* check("safe")).toEqual({
          kind: "checked",
          distinct: 15_196,
          generated: 71_075,
          depth: 24,
        });
      })
  );

  test.effect("proves delivery safety for every positive attempt limit", () =>
    Effect.gen(function* induction() {
      const spec = yield* specification;
      const ci = yield* Config.String("CI").pipe(Config.withDefault("false"));

      const result = yield* ProofChecker.use((checker) =>
        checker.prove({ budget, model: "unbounded_proof", module, spec })
      );

      if (ci !== "true" && !(yield* hasSolver)) {
        expect(result.kind === "notChecked" && result.reason).toContain("z3");

        return;
      }

      expect(result).toMatchObject({
        kind: "proved",
        backend: "spock-z3",
        missing: 0,
        omitted: 0,
      });
      expect(result.kind === "proved" && result.obligations).toBeGreaterThan(0);
    })
  );

  test.effect(
    "matches receipt replay after losing the reply and restarting, and pinpoints a repeated effect",
    () =>
      Effect.gen(function* lostAck() {
        const ledger = yield* makeMemoryDeliveryLedger();

        const recipient = yield* makeRecipient().pipe(
          Effect.provideService(DeliveryLedger, ledger)
        );

        const snapshot = Effect.gen(function* snapshot() {
          const { receipt } = yield* ledger.readState(submissionId);

          return {
            effects: recipient.deliveries.length,
            ledger: observedKeys(receipt),
          };
        });

        const initial = yield* snapshot;
        yield* recipient.receive(submissionId, 1);
        const first = yield* snapshot;
        yield* recipient.crash();
        yield* recipient.recover();
        const restarted = yield* snapshot;
        yield* recipient.receive(submissionId, 2);
        expect(recipient.receipts).toEqual(["Applied", "Replayed"]);
        const replayed = yield* snapshot;

        const prefix = [
          { state: initial },
          { action: "apply", state: { ...first, attempts: 1 } },
          { action: "lose_ack", state: first },
          { action: "crash_recipient", state: { recipient_up: false } },
          { action: "recover_recipient", state: restarted },
        ];

        const observe = (effects: number) =>
          traceRecipient([
            ...prefix,
            { action: "apply", state: { ...replayed, effects, attempts: 2 } },
          ]);

        expect(yield* observe(replayed.effects)).toMatchObject({
          kind: "matched",
          matched: 6,
        });
        const planted = yield* observe(replayed.effects + 1);

        expect(planted).toMatchObject({
          kind: "diverged",
          line: 6,
          matched: 5,
        });
        expect(planted.kind === "diverged" && planted.summary).toContain(
          "effects: observed 2, expected 1"
        );
      })
  );

  test.effect("preserves uncertainty at exhaustion without a receipt", () =>
    Effect.gen(function* exhaustion() {
      const ledger = yield* makeMemoryDeliveryLedger();
      const initial = yield* ledger.readState(submissionId);
      yield* ledger.recordDeadLetter({
        key: submissionId,
        attempts: maxAttempts,
        reason: "unconfirmed",
      });
      const { receipt, deadLetter } = yield* ledger.readState(submissionId);
      const closed = yield* Effect.fromNullishOr(deadLetter);

      const result = yield* traceRecipient([
        {
          state: {
            ledger: observedKeys(initial.receipt),
          },
        },
        {
          action: "unconfirmed",
          state: {
            attempts: closed.attempts,
            ledger: observedKeys(receipt),
            remote_effect: remoteEffects[closed.remoteEffect],
          },
        },
      ]);

      expect(result).toMatchObject({ kind: "matched", matched: 2 });
    })
  );

  for (const [suffix, invariant] of cases) {
    test.effect(`${suffix} breaks ${invariant} only without its guard`, () =>
      Effect.gen(function* witness() {
        const result = yield* check(
          suffix === "FreshKeyOnRetry" && invariant === "at_most_one_effect"
            ? "FreshKeyDuplicates"
            : suffix
        );

        expect(result).toMatchObject({
          kind: "counterexample",
          kindDetail: "invariant",
          violated: `State::${invariant}`,
        });

        if (result.kind !== "counterexample") {
          return yield* Effect.die(result);
        }

        if (invariant === "at_most_one_effect" && suffix !== "Duplicate") {
          expect(result.trace.map((step) => step.action)).toContain(
            "State::lose_ack"
          );
        }

        yield* replay(result.trace, invariant, suffix);

        return yield* replay(result.trace, invariant);
      })
    );
  }
});
