import { expect, it } from "@effect/vitest";
import { makeBarrier, replayTrace } from "@rat-stack/spec";
import type { Counterexample, TraceDriver } from "@rat-stack/spec";
import { Clock, Effect, Fiber, FileSystem, Layer, Path } from "effect";
import type { Scope } from "effect";
import { TestClock } from "effect/testing";

import {
  DeliveryLedger,
  makeMemoryDeliveryLedger,
  memoryDeliveryLedgerLayer,
} from "../src/delivery-ledger.js";
import { ContactRefSchema } from "../src/intake-events.js";
import { JoinContactStore } from "../src/join-contact-store.js";
import {
  JoinDeliveryDeadline,
  runJoinDelivery,
} from "../src/join-delivery-machine.js";
import {
  checkSpec,
  onlyInvariant,
  protocolLayer,
} from "./fixtures/protocol-spec.js";
import { scriptedIntakeLayer } from "./fixtures/scripted-intake.js";

const module = "DeliveryReplay";

const submissionId = "1";

const maxAttempts = 5;

const cases = [
  ["MissingDedupe", "AtMostOneEffect"],
  ["Duplicate", "AtMostOneEffect"],
  ["ForgetLedger", "AtMostOneEffect"],
  ["FreshKeyOnRetry", "StableKeyAcrossRetries"],
  ["FreshKeyOnRetry", "AtMostOneEffect"],
  ["SilentDrop", "NoSilentDrop"],
  ["CoerceUnknown", "UnknownRemoteEffectPreserved"],
  ["LostAckOverwritesDeadLetter", "DeadLetterIsTerminal"],
] as const;

type Fault = (typeof cases)[number][0];

const check = Effect.fnUntraced(function* check(
  suffix: Fault | "",
  invariant?: string
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.resolve(import.meta.dirname, "../spec", module);

  const configs = {
    "": files.readFileString(`${base}.cfg`),
    MissingDedupe: files.readFileString(`${base}MissingDedupe.cfg`),
    Duplicate: files.readFileString(`${base}Duplicate.cfg`),
    ForgetLedger: files.readFileString(`${base}ForgetLedger.cfg`),
    FreshKeyOnRetry: files.readFileString(`${base}FreshKeyOnRetry.cfg`),
    CoerceUnknown: files.readFileString(`${base}CoerceUnknown.cfg`),
    SilentDrop: files.readFileString(`${base}SilentDrop.cfg`),
    LostAckOverwritesDeadLetter: files.readFileString(
      `${base}LostAckOverwritesDeadLetter.cfg`
    ),
  };

  const cfg = yield* configs[suffix];

  return yield* checkSpec({
    budget: "20 seconds",
    module,
    cfg:
      invariant === undefined
        ? cfg
        : yield* Effect.fromOption(onlyInvariant(cfg, invariant)),
    spec: yield* files.readFileString(`${base}.tla`),
  });
});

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
        return "done";
      }

      if ((yield* ledgerState).deadLetter !== null) {
        return "dead_letter";
      }

      if (active) {
        return "waiting";
      }

      return (yield* read)?.pending === "delivery" ? "pending" : "dropped";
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
        ["Send", send],
        ["CrashRecipient", recipient.crash],
        ["RecoverRecipient", recipient.recover],
        ["Apply", () => active?.apply ?? Effect.die("No packet to deliver")],
        [
          "Duplicate",
          () =>
            Effect.sync(() => {
              const key = keys.at(-1);
              copy =
                key === undefined ? undefined : { key, attempt: keys.length };
            }),
        ],
        [
          "ApplyCopy",
          () =>
            copy === undefined
              ? Effect.die("No duplicate packet")
              : recipient.receive(copy.key, copy.attempt),
        ],
        ["LoseAck", expire],
        ["DropPacket", expire],
        [
          "Unconfirmed",
          () => {
            uncertain = true;

            return expire();
          },
        ],
        [
          "Timeout",
          () => {
            lateAck = true;

            return expire();
          },
        ],
        ["Ack", acknowledge],
      ]),
      observe: Effect.gen(function* observe() {
        return {
          attempts: keys.length,
          effects: recipient.deliveries.length,
          phase: JSON.stringify(yield* phase),
          remoteEffect: JSON.stringify(
            (yield* ledgerState).deadLetter?.remoteEffect ?? "open"
          ),
          keys:
            invariant === "StableKeyAcrossRetries"
              ? `<<${keys.join(", ")}>>`
              : undefined,
        };
      }),
      project: ({ state }) => ({
        attempts: Number(state.attempts),
        effects: Number(state.effects),
        phase: String(state.phase),
        remoteEffect: String(state.remoteEffect),
        keys: invariant === "StableKeyAcrossRetries" ? state.keys : undefined,
      }),
    };

    if (fault === undefined) {
      const divergence = yield* Effect.flip(replayTrace(trace, driver));
      expect(divergence._tag).toBe("TraceDivergence");
      expect(divergence).toMatchObject({ index: trace.length - 1 });
    } else {
      yield* replayTrace(trace, driver);
    }

    if (invariant === "AtMostOneEffect") {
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
    } else if (invariant === "StableKeyAcrossRetries") {
      expect(keys).toEqual([submissionId, fault ? "2" : submissionId]);
      yield* expire();
    } else {
      expect(keys).toHaveLength(maxAttempts);

      if (!fault) {
        expect(yield* phase).toBe("dead_letter");
        const { receipt, deadLetter } = yield* ledgerState;
        expect(deadLetter).toMatchObject({
          key: submissionId,
          attempts: maxAttempts,
          remoteEffect: new Map([
            ["DeadLetterIsTerminal", "applied"],
            ["UnknownRemoteEffectPreserved", "unknown"],
            ["NoSilentDrop", "not-applied"],
          ]).get(invariant),
        });
        expect(receipt !== null).toBe(invariant === "DeadLetterIsTerminal");
      }

      expect(yield* read).toBeUndefined();
      expect(recipient.deliveries).toEqual(
        invariant === "DeadLetterIsTerminal" ? [submissionId] : []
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

it.layer(protocolLayer, { excludeTestServices: true })(
  "delivery replay",
  (test) => {
    test.effect(
      "exhausts delivery and restart schedules with zero queued states",
      () =>
        Effect.gen(function* safety() {
          const result = yield* check("");
          expect(result.kind).toBe("checked");
          expect(result.kind === "checked" && result.distinct).toBe(15_196);
        })
    );

    for (const [suffix, invariant] of cases) {
      test.effect(`${suffix} breaks ${invariant} only without its guard`, () =>
        Effect.gen(function* witness() {
          const result = yield* check(
            suffix,
            suffix === "FreshKeyOnRetry" && invariant === "AtMostOneEffect"
              ? invariant
              : undefined
          );

          expect(result).toMatchObject({
            kind: "counterexample",
            kindDetail: "invariant-violation",
            violated: invariant,
          });

          if (result.kind !== "counterexample") {
            return yield* Effect.die(result);
          }

          if (invariant === "AtMostOneEffect" && suffix !== "Duplicate") {
            expect(result.trace.map((step) => step.action)).toContain(
              "LoseAck"
            );
          }

          yield* replay(result.trace, invariant, suffix);

          return yield* replay(result.trace, invariant);
        })
      );
    }
  }
);
