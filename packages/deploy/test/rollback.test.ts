import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Ref,
  Result,
  Schema,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { DeployStepError } from "../src/contracts.js";
import type { ApplyReceipt } from "../src/contracts.js";
import { ReceiptStore } from "../src/receipt-store.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import { WorkerDeployments } from "../src/worker-deployments.js";
import { healthySite } from "./fixtures/site-fake.js";

it.effect.prop(
  "repeated recovery preserves its source and does not redeploy an already restored version",
  {
    alreadyCurrent: Schema.Boolean,
  },
  ({ alreadyCurrent }) =>
    Effect.gen(function* testRecovery() {
      const current = yield* Ref.make(alreadyCurrent ? "prior" : "new");
      const deployments: string[] = [];

      const source = {
        path: "apply.json",
        profile: "fixture",
        receipt: {
          notUpdated: [],
          outcome: "applied",
          previousVersions: { worker: "prior" },
          profile: "fixture",
          retainedOrphans: [],
          updated: ["worker"],
          versions: { worker: "new" },
        },
      } satisfies Parameters<RollbackRunner["Service"]["restore"]>[0];

      const stores = ReceiptStore.of({
        readApply: Effect.fn("ReceiptStore.readApply")(() =>
          Effect.succeed(source)
        ),
        saveApply: Effect.fn("ReceiptStore.saveApply")(() =>
          Effect.die("rollback-must-not-overwrite-apply")
        ),
        saveRollback: Effect.fn("ReceiptStore.saveRollback")(() =>
          Effect.succeed("rollback.json")
        ),
        saveVerdict: Effect.fn("ReceiptStore.saveVerdict")(() =>
          Effect.die("rollback-must-not-write-a-verdict")
        ),
        saveWatch: Effect.fn("ReceiptStore.saveWatch")(() =>
          Effect.die("rollback-must-not-write-a-watch")
        ),
      });

      const provider = WorkerDeployments.of({
        forProfile: Effect.fn("WorkerDeployments.forProfile")(() =>
          Effect.succeed({
            current: () => Ref.get(current).pipe(Effect.asSome),
            history: () => Effect.succeed([]),
            restore: (_worker, version) =>
              Effect.sync(() => deployments.push(version)).pipe(
                Effect.andThen(Ref.set(current, version))
              ),
          })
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

      const first = yield* runner.restore(source);
      const second = yield* runner.restore(source);

      expect(first.versions).toStrictEqual({ worker: "prior" });
      expect(second.versions).toStrictEqual(first.versions);
      expect(deployments).toStrictEqual(alreadyCurrent ? [] : ["prior"]);
      expect(source.receipt.versions).toStrictEqual({ worker: "new" });
    }),
  { arbitrary: { runs: 20 } }
);

it.layer(NodeServices.layer)("receipt boundaries", (test) => {
  test.effect(
    "missing and malformed apply receipts refuse before a recovery target exists",
    () =>
      Effect.gen(function* receiptBoundary() {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectory();

        const store = yield* ReceiptStore.pipe(
          Effect.provide(ReceiptStore.layer(directory))
        );

        const missing = yield* store.readApply("fixture").pipe(Effect.result);

        expect(missing._tag).toBe("Failure");
        yield* fs.makeDirectory(`${directory}/fixture`, { recursive: true });
        yield* fs.writeFileString(
          `${directory}/fixture/last-apply.json`,
          "{bad"
        );
        const malformed = yield* store.readApply("fixture").pipe(Effect.result);

        expect(malformed._tag).toBe("Failure");
        yield* fs.remove(directory, { recursive: true });
      })
  );
});

const receiptFault = () =>
  new DeployStepError({
    keys: [],
    reason: "recovery-receipt-unavailable-or-invalid",
    step: "checks",
  });

it.effect.prop(
  "rollback qualification never waits on the third-party readiness scan, fails without the prior content identity, records why it stopped, and reports an unwritten receipt as unrecorded",
  {
    fault: Schema.Literals(["none", "unwritable", "no-profile", "bad-config"]),
    knownGeneration: Schema.Boolean,
    scanner: Schema.Literals(["fresh", "stale", "down"]),
  },
  ({ fault, knownGeneration, scanner }) =>
    Effect.gen(function* qualifyRollback() {
      const requested: string[] = [];
      const site = yield* healthySite("prior-generation", scanner, requested);
      const profileReads = yield* Ref.make(0);

      const applied = {
        contentGeneration: "next-generation",
        notUpdated: [],
        outcome: "applied",
        previousVersions: { worker: "prior" },
        profile: "fixture",
        retainedOrphans: [],
        updated: ["worker"],
        versions: { worker: "next" },
      } satisfies ApplyReceipt;

      const source = {
        path: "apply.json",
        profile: "fixture",
        receipt: knownGeneration
          ? { ...applied, previousContentGeneration: "prior-generation" }
          : applied,
      } satisfies Parameters<RollbackRunner["Service"]["restore"]>[0];

      const runner = yield* RollbackRunner.pipe(
        Effect.provide(
          RollbackRunner.layer("https://example.com").pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  ReceiptStore,
                  ReceiptStore.of({
                    readApply: Effect.fn("ReceiptStore.readApply")(() =>
                      Effect.succeed(source)
                    ),
                    saveApply: Effect.fn("ReceiptStore.saveApply")(() =>
                      Effect.succeed("apply.json")
                    ),
                    saveRollback: Effect.fn("ReceiptStore.saveRollback")(
                      function* saveRollback() {
                        if (fault === "unwritable") {
                          return yield* receiptFault();
                        }

                        return "rollback.json";
                      }
                    ),
                    saveVerdict: Effect.fn("ReceiptStore.saveVerdict")(() =>
                      Effect.succeed("verdict.json")
                    ),
                    saveWatch: Effect.fn("ReceiptStore.saveWatch")(() =>
                      Effect.succeed("watch.json")
                    ),
                  })
                ),
                Layer.succeed(
                  WorkerDeployments,
                  WorkerDeployments.of({
                    forProfile: Effect.fn("WorkerDeployments.forProfile")(
                      function* forProfile() {
                        const restoring = yield* Ref.getAndUpdate(
                          profileReads,
                          (count) => count + 1
                        );

                        if (fault === "no-profile" && restoring > 0) {
                          return yield* receiptFault();
                        }

                        return {
                          current: () => Effect.succeedSome("prior"),
                          history: () => Effect.succeed([]),
                          restore: () => Effect.void,
                        };
                      }
                    ),
                  })
                ),
                Layer.succeed(HttpClient.HttpClient, site),
                ConfigProvider.layer(
                  ConfigProvider.fromUnknown({
                    DEPLOY_CONTENT_VERSION_DEADLINE_MS:
                      fault === "bad-config" ? -1 : 0,
                  })
                )
              )
            )
          )
        )
      );

      const settled = yield* runner
        .restore(source)
        .pipe(
          Effect.flatMap(runner.check),
          Effect.flatMap(runner.record),
          Effect.result
        );

      expect(
        requested.some((url) => url.startsWith("https://isitagentready.com"))
      ).toBe(false);

      const stopped =
        fault === "unwritable" ||
        fault === "no-profile" ||
        (fault === "bad-config" && knownGeneration);

      if (Result.isFailure(settled)) {
        expect(stopped).toBe(true);
        expect(settled.failure.recorded === false).toBe(fault === "unwritable");
        expect(settled.failure.receipt.failure?.reason).toBe(
          fault === "bad-config"
            ? "content-version-retry-input-invalid"
            : "recovery-receipt-unavailable-or-invalid"
        );

        return;
      }

      expect(stopped).toBe(false);
      const qualified = settled.success;
      expect(qualified.outcome).toBe(knownGeneration ? "healthy" : "failed");
      expect(qualified.failure).toStrictEqual(
        knownGeneration
          ? undefined
          : {
              checks: ["rollback-content-generation-unavailable"],
              reason: "rollback-qualification-failed",
            }
      );
      expect(
        qualified.checks
          .filter((row) => row.outcome !== "passed")
          .map((row) => row.check)
      ).toStrictEqual(
        knownGeneration ? [] : ["rollback-content-generation-unavailable"]
      );
    }).pipe(Effect.scoped),
  { arbitrary: { runs: 48 } }
);
