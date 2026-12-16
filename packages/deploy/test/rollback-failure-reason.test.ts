import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref, Result, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { DeployStepError } from "../src/contracts.js";
import type { RollbackReceipt } from "../src/contracts.js";
import type { WorkerDeploymentSession } from "../src/deployment-session.js";
import { ReceiptStore } from "../src/receipt-store.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import { watchFailure, watchReceipt } from "../src/watch-receipt.js";
import { WorkerDeployments } from "../src/worker-deployments.js";

const Fault = Schema.Literals(["profile", "read", "restore", "unconfirmed"]);

const refused = (reason: DeployStepError["reason"], worker: string) =>
  new DeployStepError({ keys: [worker], reason, step: "apply" });

const Index = Schema.Int.check(Schema.isBetween({ maximum: 3, minimum: 0 }));

const expectedFailure = (
  fault: typeof Fault.Type,
  worker: string
): NonNullable<RollbackReceipt["failure"]> => {
  if (fault === "profile") {
    return { reason: "profile-credential-unavailable" };
  }

  if (fault === "read") {
    return { reason: "worker-deployment-read-refused", worker };
  }

  return fault === "restore"
    ? { reason: "worker-rollback-refused", worker }
    : { reason: "worker-rollback-unconfirmed", worker };
};

it.effect.prop(
  "a failed rollback records the reason and the Worker it stopped at, on disk and in the watch refusal",
  { count: Index, fault: Fault, failing: Index },
  ({ count, fault, failing }) =>
    Effect.gen(function* failedRollback() {
      const workers = Array.from(
        { length: count + 1 },
        (_, index) => `worker-${index}`
      );

      const stopAt = Math.min(failing, count);
      const broken = workers[stopAt] ?? "worker-0";
      const live = yield* Ref.make(new Map<string, string>());
      const saved: RollbackReceipt[] = [];

      const source = {
        path: "apply.json",
        profile: "fixture",
        receipt: {
          notUpdated: [],
          outcome: "applied",
          previousVersions: Object.fromEntries(
            workers.map((worker) => [worker, `${worker}-prior`])
          ),
          profile: "fixture",
          retainedOrphans: [],
          updated: workers,
          versions: Object.fromEntries(
            workers.map((worker) => [worker, `${worker}-next`])
          ),
        },
      } satisfies Parameters<RollbackRunner["Service"]["restore"]>[0];

      const session: WorkerDeploymentSession = {
        current: (worker) =>
          fault === "read" && worker === broken
            ? Effect.fail(refused("worker-deployment-read-refused", worker))
            : Ref.get(live).pipe(
                Effect.map(
                  (versions) => versions.get(worker) ?? `${worker}-next`
                ),
                Effect.asSome
              ),
        history: () => Effect.succeed([]),
        restore: (worker, version) => {
          if (worker !== broken) {
            return Ref.update(live, (versions) =>
              new Map(versions).set(worker, version)
            );
          }

          return fault === "restore"
            ? Effect.fail(refused("worker-rollback-refused", worker))
            : Effect.void;
        },
      };

      const provider = WorkerDeployments.of({
        forProfile: Effect.fn("WorkerDeployments.forProfile")(
          function* openSession() {
            if (fault === "profile") {
              return yield* new DeployStepError({
                keys: [],
                reason: "profile-credential-unavailable",
                step: "preflight",
              });
            }

            return session;
          }
        ),
      });

      const stores = ReceiptStore.of({
        readApply: Effect.fn("ReceiptStore.readApply")(() =>
          Effect.succeed(source)
        ),
        saveApply: Effect.fn("ReceiptStore.saveApply")(() =>
          Effect.die("rollback-must-not-overwrite-apply")
        ),
        saveRollback: Effect.fn("ReceiptStore.saveRollback")((receipt) =>
          Effect.sync(() => {
            saved.push(receipt);

            return "rollback.json";
          })
        ),
        saveVerdict: Effect.fn("ReceiptStore.saveVerdict")(() =>
          Effect.die("rollback-must-not-write-a-verdict")
        ),
        saveWatch: Effect.fn("ReceiptStore.saveWatch")(() =>
          Effect.die("rollback-must-not-write-a-watch")
        ),
      });

      const runner = yield* RollbackRunner.pipe(
        Effect.provide(
          RollbackRunner.layer("https://example.test").pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(ReceiptStore, stores),
                Layer.succeed(WorkerDeployments, provider),
                Layer.succeed(
                  HttpClient.HttpClient,
                  HttpClient.make(() => Effect.die("no-network-during-restore"))
                )
              )
            )
          )
        )
      );

      const result = yield* runner.restore(source).pipe(Effect.result);
      const expected = expectedFailure(fault, broken);
      const restoredFirst = fault === "profile" ? [] : workers.slice(0, stopAt);

      expect(Result.isFailure(result)).toBe(true);

      const receipt = Result.isFailure(result)
        ? result.failure.receipt
        : undefined;

      expect(receipt?.outcome).toBe("failed");
      expect(receipt?.failure).toStrictEqual(expected);
      expect(receipt?.completed).toStrictEqual(restoredFirst);
      expect(saved.at(-1)).toStrictEqual(receipt);

      const message =
        receipt === undefined
          ? ""
          : (watchFailure(
              watchReceipt("fixture", "rollback-failed", { rollback: receipt })
            )?.message ?? "");

      expect(message).toContain(`\`${expected.reason}\``);
      expect(message.includes(` at ${broken} `)).toBe(fault !== "profile");
      expect(message).toMatch(
        /refused: post-deploy-watch-rollback-failed\. .+ Fix: .+/u
      );
    }),
  { arbitrary: { runs: 200 } }
);
