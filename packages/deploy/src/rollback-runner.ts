import { gateOutcome } from "@rat-stack/check-harness";
import { Clock, Context, Effect, Layer, Option, Result } from "effect";

import { measuredCheck, postDeployChecks } from "./checks.js";
import type {
  RollbackFailure,
  RollbackInput,
  RollbackReceipt,
  RollbackSource,
} from "./contracts.js";
import { ReceiptStore } from "./receipt-store.js";
import { RollbackFailed } from "./rollback-failed.js";
import type { RollbackRefused } from "./rollback-refused.js";
import { WorkerDeployments } from "./worker-deployments.js";

export class RollbackRunner extends Context.Service<
  RollbackRunner,
  {
    readonly load: (
      input: RollbackInput
    ) => Effect.Effect<RollbackSource, RollbackRefused>;
    readonly restore: (
      source: RollbackSource
    ) => Effect.Effect<RollbackReceipt, RollbackFailed>;
    readonly check: (
      receipt: RollbackReceipt
    ) => Effect.Effect<RollbackReceipt, RollbackFailed>;
    readonly record: (
      receipt: RollbackReceipt
    ) => Effect.Effect<RollbackReceipt, RollbackFailed>;
  }
>()("@rat-stack/deploy/rollback-runner/RollbackRunner") {
  static layer = (baseUrl: string) =>
    Layer.effect(
      RollbackRunner,
      Effect.gen(function* makeRollbackRunner() {
        const receipts = yield* ReceiptStore;
        const deployments = yield* WorkerDeployments;

        const load = (input: RollbackInput) =>
          receipts
            .readApply(input.profile, input.receipt)
            .pipe(
              Effect.map((source) => ({ ...source, profile: input.profile }))
            );

        const record = (receipt: RollbackReceipt) =>
          receipts.saveRollback(receipt).pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Rollback failures expose a receipt only; upstream provider and receipt errors must not retain credential material.
                new RollbackFailed({
                  receipt: {
                    ...receipt,
                    failure: receipt.failure ?? {
                      reason: "receipt-write-refused",
                    },
                    outcome: "unknown",
                  },
                  recorded: false,
                })
            ),
            Effect.as(receipt)
          );

        const restore = Effect.fn("RollbackRunner.restore")(function* restore(
          source: RollbackSource
        ) {
          let receipt: RollbackReceipt = {
            checks: [],
            completed: [],
            observedAt: yield* Clock.currentTimeMillis,
            operation: "rollback",
            outcome: "restoring",
            profile: source.profile,
            source,
            targets: source.receipt.previousVersions ?? {},
            versions: {},
          };

          yield* record(receipt);

          const stopped = Effect.fnUntraced(function* stopRollback(
            failure: RollbackFailure
          ) {
            receipt = { ...receipt, failure, outcome: "failed" };
            yield* record(receipt);

            return yield* new RollbackFailed({ receipt });
          });

          const opened = yield* deployments
            .forProfile(source.profile)
            .pipe(Effect.result);

          if (Result.isFailure(opened)) {
            return yield* stopped({ reason: opened.failure.reason });
          }

          const session = opened.success;

          const completed: string[] = [];
          const confirmed: Record<string, string> = {};

          for (const [worker, version] of Object.entries(receipt.targets)) {
            const restored = yield* Effect.gen(function* restoreWorker() {
              const current = yield* session.current(worker);

              if (Option.isNone(current) || current.value !== version) {
                yield* session.restore(worker, version);
              }

              const live = yield* session.current(worker);

              return Option.isSome(live) && live.value === version;
            }).pipe(Effect.result);

            if (Result.isFailure(restored)) {
              return yield* stopped({
                reason: restored.failure.reason,
                worker,
              });
            }

            if (!restored.success) {
              return yield* stopped({
                reason: "worker-rollback-unconfirmed",
                worker,
              });
            }

            completed.push(worker);
            confirmed[worker] = version;
            receipt = Object.assign(receipt, {
              completed: [...completed],
              versions: { ...confirmed },
            });
            yield* record(receipt);
          }

          return {
            ...receipt,
            observedAt: yield* Clock.currentTimeMillis,
            outcome: "restored",
          } satisfies RollbackReceipt;
        });

        const check = Effect.fn("RollbackRunner.check")(function* check(
          receipt: RollbackReceipt
        ) {
          const session = yield* deployments.forProfile(receipt.profile).pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Profile failures can contain credentials before redaction; the rollback error must stay opaque.
                new RollbackFailed({ receipt, recorded: false })
            )
          );

          const generation = receipt.source.receipt.previousContentGeneration;

          const checks =
            generation === undefined
              ? [
                  yield* measuredCheck(
                    "rollback-content-generation-unavailable",
                    Effect.succeed(false)
                  ),
                ]
              : yield* postDeployChecks(
                  baseUrl,
                  generation,
                  receipt.observedAt,
                  { rateLimit: "wait-once", thirdParty: "exclude" }
                ).pipe(
                  Effect.mapError(
                    () =>
                      // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Rollback diagnostics are restricted to receipt checks; untrusted upstream HTTP details must not survive as causes.
                      new RollbackFailed({ receipt, recorded: false })
                  )
                );

          for (const [worker, expected] of Object.entries(receipt.targets)) {
            checks.push(
              yield* measuredCheck(
                `worker-version:${worker}`,
                session
                  .current(worker)
                  .pipe(
                    Effect.map(
                      (live) => Option.isSome(live) && live.value === expected
                    )
                  )
              )
            );
          }

          let outcome: RollbackReceipt["outcome"] = "unknown";

          if (checks.every((value) => gateOutcome(value) === "pass")) {
            outcome = "healthy";
          } else if (checks.some((value) => gateOutcome(value) === "fail")) {
            outcome = "failed";
          }

          return { ...receipt, checks, outcome } satisfies RollbackReceipt;
        });

        const services =
          yield* Effect.context<Effect.Services<ReturnType<typeof check>>>();

        return RollbackRunner.of({
          check: Effect.fnUntraced(function* checkWithServices(receipt) {
            return yield* check(receipt).pipe(Effect.provideContext(services));
          }),
          load,
          record,
          restore,
        });
      })
    );
}
