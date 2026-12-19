import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Clock, Effect, Predicate } from "effect";

import { durableDeliveryLedger } from "../../src/delivery-ledger-store.js";
import * as ShadowTrace from "../../src/shadow-trace.js";

export class DeliveryRecipient extends Cloudflare.DurableObject<DeliveryRecipient>()(
  "DeliveryRecipient",
  Cloudflare.DurableObjectState.pipe(
    Effect.map((state) =>
      Effect.gen(function* instance() {
        const runtime = yield* Effect.context<RuntimeContext>();
        const ledger = durableDeliveryLedger(state, runtime);

        const generation =
          ((yield* state.storage.get<number>("generation")) ?? 0) + 1;

        yield* state.storage.put("generation", generation);

        const count = state.storage
          .get<number>("effects")
          .pipe(Effect.map((value) => value ?? 0));

        const effect = Effect.gen(function* deliver() {
          const next = (yield* count) + 1;
          yield* state.storage.put("effects", next);

          return `result-${next}`;
        });

        const apply = (key: string, attempt: number) =>
          ledger.applyOnce({ key, attempt, maxAttempts: 5, effect });

        const trace = ShadowTrace.makeShadowTraceRecorder(state.storage, {
          enabled: true,
          maxEvents: 9,
        });

        const disabled = ShadowTrace.makeShadowTraceRecorder(state.storage);

        const rejecting = ShadowTrace.makeShadowTraceRecorder(
          {
            ...state.storage,
            put: (key) =>
              Predicate.isString(key)
                ? state.storage.put(key, Symbol("uncloneable"))
                : state.storage.put(key),
          },
          { enabled: true, maxEvents: 9 }
        );

        const observe = Effect.fnUntraced(function* observe(
          key: string,
          receipt: { readonly key: string } | null
        ) {
          return {
            effects: yield* count,
            ledger: receipt === null ? [] : [receipt.key === key ? 1 : 2],
          };
        });

        return {
          apply,
          begin: Effect.fnUntraced(function* begin(key: string, seq: number) {
            const { receipt } = yield* ledger.readState(key);

            yield* trace.record({
              seq,
              action: generation > 1 ? "recover_recipient" : "init",
              state: { ...(yield* observe(key, receipt)), recipient_up: true },
              recordedAt: yield* Clock.currentTimeMillis,
            });

            return generation;
          }),
          shadowApply: Effect.fnUntraced(function* shadowApply(
            key: string,
            attempt: number,
            seq: number,
            options: {
              enabled: boolean;
              duplicate: boolean;
              reject: boolean;
              loseAck: boolean;
            }
          ) {
            const active = options.reject ? rejecting : trace;
            const recorder = options.enabled ? active : disabled;
            const sent = yield* Clock.currentTimeMillis;
            const outcome = yield* apply(key, attempt);

            if (options.duplicate) {
              yield* effect;
            }

            yield* state.waitUntil(
              Effect.gen(function* capture() {
                yield* recorder.record({
                  seq,
                  action: "send",
                  state: { attempts: attempt },
                  recordedAt: sent,
                });

                if (!options.enabled) {
                  return;
                }

                const observation = yield* observe(
                  key,
                  "receipt" in outcome ? outcome.receipt : null
                );

                yield* recorder.record({
                  seq: seq + 1,
                  action: "apply",
                  state: observation,
                  recordedAt: yield* Clock.currentTimeMillis,
                });
                yield* recorder.record({
                  seq: seq + 2,
                  ...(options.loseAck
                    ? { action: "lose_ack" }
                    : { action: "ack", args: [attempt] }),
                  state: observation,
                  recordedAt: yield* Clock.currentTimeMillis,
                });
              })
            );

            return outcome;
          }),
          exportTrace: () => trace.exportNdjson(),
          dropped: () =>
            Effect.zipWith(trace.dropped, rejecting.dropped, (a, b) => a + b),
          clearTrace: () => trace.clear(),
          close: (
            key: string,
            attempts: number,
            remoteEffect: "unknown" | "not-applied"
          ) =>
            ledger.recordDeadLetter({
              key,
              attempts,
              remoteEffect,
              reason:
                remoteEffect === "unknown" ? "unconfirmed" : "attempt-limit",
            }),
          inspect: Effect.fnUntraced(function* inspect(key: string) {
            return {
              generation,
              effects: yield* count,
              state: yield* ledger.readState(key),
            };
          }),
          restart: Effect.fnUntraced(function* restart(seq?: number) {
            if (seq !== undefined) {
              yield* trace.record({
                seq,
                action: "crash_recipient",
                state: { recipient_up: false },
                recordedAt: yield* Clock.currentTimeMillis,
              });
              yield* state.storage.sync();
            }

            yield* state.abort("restart delivery recipient");
          }),
        };
      })
    )
  )
) {}
