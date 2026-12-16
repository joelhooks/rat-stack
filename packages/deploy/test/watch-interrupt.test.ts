import { expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import type { Verdict } from "@rat-stack/check-harness";
import {
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
} from "effect";

import type { ApplyReceipt, RollbackReceipt } from "../src/contracts.js";
import { DeployRunner } from "../src/deploy-runner.js";
import { runDeploy } from "../src/machine.js";
import { RollbackFailed } from "../src/rollback-failed.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import { lingeringWatchHost, WatchHost } from "../src/watch-host.js";
import { watchFailure } from "../src/watch-receipt.js";
import type { WatchOutcome, WatchReceipt } from "../src/watch-receipt.js";

const Settled = Schema.Literals(["held", "rolled-back", "rollback-failed"]);

const applied: ApplyReceipt = {
  appliedAt: 0,
  contentGeneration: "generation",
  notUpdated: [],
  outcome: "applied",
  previousVersions: { Mischief: "prior" },
  profile: "fixture",
  retainedOrphans: [],
  updated: ["Mischief"],
  versions: { Mischief: "next" },
};

const watchVerdictFor = (settled: typeof Settled.Type): Verdict => ({
  check: "post-deploy-watch",
  control: 1,
  counts: {},
  observedAt: 1,
  reason: "synthetic",
  ...(settled === "held"
    ? { exitCode: 3, outcome: "not-settled", status: "hold" }
    : { exitCode: 2, outcome: "failed", status: "red" }),
});

const passed: Verdict = {
  check: "synthetic",
  control: 1,
  counts: {},
  exitCode: 0,
  observedAt: 1,
  outcome: "passed",
  reason: "synthetic",
  status: "green",
};

const rollbackReceipt = (outcome: RollbackReceipt["outcome"]) =>
  ({
    checks: [],
    completed: ["Mischief"],
    observedAt: 0,
    operation: "rollback",
    outcome,
    profile: "fixture",
    source: { path: "last-apply.json", profile: "fixture", receipt: applied },
    targets: { Mischief: "prior" },
    versions: { Mischief: "prior" },
  }) satisfies RollbackReceipt;

const deployWith = Effect.fnUntraced(function* deployWith(
  settled: typeof Settled.Type,
  recordWatch: DeployRunner["Service"]["recordWatch"],
  restoreFails: RollbackFailed | undefined,
  restoring?: {
    readonly started: Deferred.Deferred<boolean>;
    readonly release: Deferred.Deferred<boolean>;
  }
) {
  const runner = DeployRunner.of({
    apply: Effect.fn("DeployRunner.apply")(() => Effect.succeed(applied)),
    checks: Effect.fn("DeployRunner.checks")(() => Effect.succeed([passed])),
    plan: Effect.fn("DeployRunner.plan")(() =>
      Effect.succeed({
        receipt: { ...applied, outcome: "prepared" as const },
        rows: [{ action: "update" as const, resource: "Mischief" }],
      })
    ),
    preflight: Effect.fn("DeployRunner.preflight")(() => Effect.succeed([])),
    recordWatch,
    source: Effect.fn("DeployRunner.source")(() =>
      Effect.succeed({ changed: [], head: "a".repeat(40) })
    ),
    watch: Effect.fn("DeployRunner.watch")(() =>
      Effect.succeed(watchVerdictFor(settled))
    ),
  });

  const rollbacks = RollbackRunner.of({
    check: Effect.fn("RollbackRunner.check")((receipt) =>
      Effect.succeed({ ...receipt, outcome: "healthy" as const })
    ),
    load: Effect.fn("RollbackRunner.load")(() =>
      Effect.succeed({
        path: "last-apply.json",
        profile: "fixture",
        receipt: applied,
      })
    ),
    record: Effect.fn("RollbackRunner.record")((receipt) =>
      Effect.succeed(receipt)
    ),
    restore: Effect.fn("RollbackRunner.restore")(function* restore() {
      if (restoring !== undefined) {
        yield* Deferred.succeed(restoring.started, true);
        yield* Deferred.await(restoring.release);
      }

      if (restoreFails !== undefined) {
        return yield* restoreFails;
      }

      return rollbackReceipt("restored");
    }),
  });

  const scope = yield* Scope.make();
  const host = yield* Layer.buildWithScope(lingeringWatchHost, scope);

  yield* runDeploy({ allow: [], mode: "prod", profile: "fixture" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(DeployRunner, runner),
        Layer.succeed(RollbackRunner, rollbacks),
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
        Approval.allowAll
      )
    ),
    Effect.provideContext(host)
  );

  return { host, scope };
});

it.effect(
  "a watch rollback whose receipt was not written says so in the watch receipt and its refusal",
  () =>
    Effect.gen(function* unwrittenRollback() {
      const recorded: WatchReceipt[] = [];

      const { host, scope } = yield* deployWith(
        "rollback-failed",
        Effect.fn("DeployRunner.recordWatch")((receipt) =>
          Effect.sync(() => {
            recorded.push(receipt);

            return "watch.json";
          })
        ),
        new RollbackFailed({
          receipt: {
            ...rollbackReceipt("unknown"),
            failure: { reason: "receipt-write-refused" },
          },
          recorded: false,
        })
      );

      yield* WatchHost.use((watches) => watches.settle).pipe(
        Effect.provideContext(host)
      );

      yield* Scope.close(scope, Exit.void);

      const [receipt] = recorded;

      expect(receipt?.outcome).toBe("rollback-failed");
      expect(receipt?.rollbackRecorded).toBe(false);
      expect(
        receipt === undefined ? "" : (watchFailure(receipt)?.message ?? "")
      ).toContain("`last-rollback.json` was not written");
    })
);

it.effect.prop(
  "an interrupt while the settled watch receipt is being written keeps that outcome instead of recording interrupted",
  { settled: Settled },
  ({ settled }) =>
    Effect.gen(function* interruptDuringWrite() {
      const recorded: WatchReceipt[] = [];
      const writing = yield* Deferred.make<boolean>();
      const neverWritten = yield* Deferred.make<boolean>();
      let writes = 0;

      const runner = DeployRunner.of({
        apply: Effect.fn("DeployRunner.apply")(() => Effect.succeed(applied)),
        checks: Effect.fn("DeployRunner.checks")(() =>
          Effect.succeed([passed])
        ),
        plan: Effect.fn("DeployRunner.plan")(() =>
          Effect.succeed({
            receipt: { ...applied, outcome: "prepared" as const },
            rows: [{ action: "update" as const, resource: "Mischief" }],
          })
        ),
        preflight: Effect.fn("DeployRunner.preflight")(() =>
          Effect.succeed([])
        ),
        recordWatch: Effect.fn("DeployRunner.recordWatch")((receipt) => {
          writes += 1;

          const write = Effect.sync(() => {
            recorded.push(receipt);

            return "watch.json";
          });

          return writes === 1
            ? Deferred.succeed(writing, true).pipe(
                Effect.andThen(Deferred.await(neverWritten)),
                Effect.andThen(write)
              )
            : write;
        }),
        source: Effect.fn("DeployRunner.source")(() =>
          Effect.succeed({ changed: [], head: "a".repeat(40) })
        ),
        watch: Effect.fn("DeployRunner.watch")(() =>
          Effect.succeed(watchVerdictFor(settled))
        ),
      });

      const rollbacks = RollbackRunner.of({
        check: Effect.fn("RollbackRunner.check")((receipt) =>
          Effect.succeed({ ...receipt, outcome: "healthy" as const })
        ),
        load: Effect.fn("RollbackRunner.load")(() =>
          Effect.succeed({
            path: "last-apply.json",
            profile: "fixture",
            receipt: applied,
          })
        ),
        record: Effect.fn("RollbackRunner.record")((receipt) =>
          Effect.succeed(receipt)
        ),
        restore: Effect.fn("RollbackRunner.restore")(function* restore() {
          if (settled === "rollback-failed") {
            return yield* new RollbackFailed({
              receipt: rollbackReceipt("failed"),
            });
          }

          return rollbackReceipt("restored");
        }),
      });

      const scope = yield* Scope.make();
      const host = yield* Layer.buildWithScope(lingeringWatchHost, scope);

      yield* runDeploy({ allow: [], mode: "prod", profile: "fixture" }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(DeployRunner, runner),
            Layer.succeed(RollbackRunner, rollbacks),
            ConfigProvider.layer(ConfigProvider.fromUnknown({})),
            Approval.allowAll
          )
        ),
        Effect.provideContext(host)
      );

      yield* Deferred.await(writing);

      const closing = yield* Scope.close(scope, Exit.void).pipe(
        Effect.forkChild
      );

      yield* Fiber.join(closing);

      const outcomes: WatchOutcome[] = recorded.map(
        (receipt) => receipt.outcome
      );

      expect(outcomes).toStrictEqual([settled]);
    }),
  { arbitrary: { runs: 9 } }
);

it.effect(
  "an interrupt during the watch rollback keeps the failing watch check and names the interrupted rollback",
  () =>
    Effect.gen(function* interruptDuringRollback() {
      const recorded: WatchReceipt[] = [];
      const started = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();

      const { scope } = yield* deployWith(
        "rolled-back",
        Effect.fn("DeployRunner.recordWatch")((receipt) =>
          Effect.sync(() => {
            recorded.push(receipt);

            return "watch.json";
          })
        ),
        undefined,
        { release, started }
      );

      yield* Deferred.await(started);
      yield* Scope.close(scope, Exit.void);

      const [receipt] = recorded;

      expect(recorded).toHaveLength(1);
      expect(receipt?.outcome).toBe("rollback-failed");
      expect(receipt?.rollbackReason).toBe("rollback-interrupted");
      expect(receipt?.check?.outcome).toBe("failed");
      expect(receipt?.fix).toContain(
        "pnpm deploy:rollback --profile fixture --yes"
      );
    })
);
