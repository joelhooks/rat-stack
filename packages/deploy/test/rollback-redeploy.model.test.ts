import { describe, expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import type { Verdict } from "@rat-stack/check-harness";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { DeployStepError, deployReport } from "../src/contracts.js";
import type { ApplyReceipt, DeployVerdict } from "../src/contracts.js";
import { DeployRunner } from "../src/deploy-runner.js";
import { runDeploy } from "../src/machine.js";
import { ReceiptStore } from "../src/receipt-store.js";
import { RollbackRefused } from "../src/rollback-refused.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import type { WatchReceipt } from "../src/watch-receipt.js";
import { WorkerDeployments } from "../src/worker-deployments.js";
import { findWorkerDrift, redeployStateVersions } from "../src/worker-drift.js";

const Sha = Schema.Literals(["a", "b", "c"]);

const Step = Schema.Struct({
  redeployRolledBack: Schema.Boolean,
  sha: Sha,
  watch: Schema.Literals(["pass", "fail"]),
});

type StepValue = typeof Step.Type;

const History = Schema.Array(Step).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8)
);

const workers = ["Website", "Mischief"] as const;

type WorkerName = (typeof workers)[number];

const buildInput = (worker: WorkerName, sha: string) =>
  worker === "Mischief" && sha !== "c" ? "mischief-ab" : `${worker}-${sha}`;

interface Version {
  readonly id: string;
  readonly input: string;
}

interface World {
  readonly built: Map<string, string>;
  lastApply: ApplyReceipt | undefined;
  readonly live: Map<WorkerName, string>;
  readonly state: Map<WorkerName, Version>;
  uploads: number;
}

const verdict = (check: string, passed: boolean): Verdict => ({
  check,
  control: 1,
  counts: {},
  observedAt: 1,
  reason: passed ? "synthetic-pass" : "synthetic-fail",
  ...(passed
    ? { exitCode: 0, outcome: "passed", status: "green" }
    : { exitCode: 2, outcome: "failed", status: "red" }),
});

const isWorker = (worker: string): worker is WorkerName =>
  worker === "Website" || worker === "Mischief";

const seeded = (): World => {
  const built = new Map<string, string>();
  const live = new Map<WorkerName, string>();
  const state = new Map<WorkerName, Version>();

  for (const worker of workers) {
    const id = `${worker}-v0`;
    const input = buildInput(worker, "a");
    built.set(id, input);
    live.set(worker, id);
    state.set(worker, { id, input });
  }

  return { built, lastApply: undefined, live, state, uploads: 0 };
};

const cloudflare = (world: World) => ({
  current: (worker: string) =>
    Effect.sync(() =>
      Option.fromUndefinedOr(
        isWorker(worker) ? world.live.get(worker) : undefined
      )
    ),
  restore: (worker: string, version: string) =>
    isWorker(worker) && world.built.has(version)
      ? Effect.sync(() => {
          world.live.set(worker, version);
        })
      : Effect.fail(
          new DeployStepError({
            keys: [worker],
            reason: "worker-rollback-refused",
            step: "apply",
          })
        ),
});

const fakeRunner = (
  world: World,
  step: StepValue,
  recorded: WatchReceipt[]
) => {
  const target = step.sha;

  const observe = (): readonly {
    readonly action: "noop" | "update";
    readonly liveVersion: string | undefined;
    readonly resource: string;
    readonly stateVersion: string | undefined;
    readonly worker: WorkerName;
  }[] =>
    workers.map((worker) => {
      const persisted = world.state.get(worker);

      return {
        action:
          persisted?.input === buildInput(worker, target) ? "noop" : "update",
        liveVersion: world.live.get(worker),
        resource: worker,
        stateVersion: persisted?.id,
        worker,
      };
    });

  let drift: ReturnType<typeof findWorkerDrift> = [];

  return DeployRunner.of({
    apply: Effect.fn("DeployRunner.apply")(function* apply(input) {
      const previousVersions = Object.fromEntries(world.live);
      const updated: string[] = [];

      for (const row of observe()) {
        if (row.action === "update") {
          world.uploads += 1;
          const id = `${row.worker}-v${world.uploads}`;
          const built = buildInput(row.worker, target);
          world.built.set(id, built);
          world.live.set(row.worker, id);
          world.state.set(row.worker, { id, input: built });
          updated.push(row.resource);
        }
      }

      if (input.redeployRolledBack === true) {
        updated.push(
          ...(yield* redeployStateVersions(drift, cloudflare(world)))
        );
      }

      const receipt: ApplyReceipt = {
        appliedAt: 1,
        contentGeneration: target,
        notUpdated: [],
        outcome: "applied",
        previousContentGeneration: "previous",
        previousVersions,
        profile: "fixture",
        retainedOrphans: [],
        updated,
        versions: Object.fromEntries(world.live),
      };

      world.lastApply = receipt;

      return receipt;
    }),
    checks: Effect.fn("DeployRunner.checks")((receipt) =>
      Effect.sync(() => [
        verdict(
          "content-version",
          workers.every(
            (worker) =>
              world.built.get(world.live.get(worker) ?? "") ===
              buildInput(worker, receipt.contentGeneration ?? "")
          )
        ),
        ...Object.entries(receipt.versions).map(([worker, version]) =>
          verdict(
            `worker-version:${worker}`,
            isWorker(worker) && world.live.get(worker) === version
          )
        ),
      ])
    ),
    plan: Effect.fn("DeployRunner.plan")(() =>
      Effect.sync(() => {
        const observations = observe();
        drift = findWorkerDrift(observations);

        return {
          drift,
          receipt: {
            contentGeneration: target,
            notUpdated: [],
            outcome: "prepared" as const,
            retainedOrphans: [],
            updated: [],
            versions: {},
          },
          rows: observations.map((row) => ({
            action: row.action,
            resource: row.resource,
          })),
        };
      })
    ),
    preflight: Effect.fn("DeployRunner.preflight")(() => Effect.succeed([])),
    recordWatch: Effect.fn("DeployRunner.recordWatch")((receipt) =>
      Effect.sync(() => {
        recorded.push(receipt);

        return "watch.json";
      })
    ),
    source: Effect.fn("DeployRunner.source")(() =>
      Effect.succeed({ changed: [], head: target.repeat(40) })
    ),
    watch: Effect.fn("DeployRunner.watch")(() =>
      Effect.succeed(verdict("post-deploy-watch", step.watch === "pass"))
    ),
  });
};

const rollbackLayer = (world: World) =>
  Layer.effect(
    RollbackRunner,
    RollbackRunner.use((real) =>
      Effect.succeed(
        RollbackRunner.of({
          ...real,
          check: Effect.fn("RollbackRunner.check")((receipt) =>
            Effect.sync(() => ({
              ...receipt,
              outcome: Object.entries(receipt.targets).every(
                ([worker, version]) =>
                  isWorker(worker) && world.live.get(worker) === version
              )
                ? ("healthy" as const)
                : ("failed" as const),
            }))
          ),
        })
      )
    )
  ).pipe(
    Layer.provide(RollbackRunner.layer("https://example.test")),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          ReceiptStore,
          ReceiptStore.of({
            readApply: Effect.fn("ReceiptStore.readApply")(
              function* readApply() {
                if (world.lastApply === undefined) {
                  return yield* new RollbackRefused({
                    reason: "recovery-receipt-unavailable-or-invalid",
                  });
                }

                return { path: "last-apply.json", receipt: world.lastApply };
              }
            ),
            saveApply: Effect.fn("ReceiptStore.saveApply")(() =>
              Effect.succeed("apply.json")
            ),
            saveRollback: Effect.fn("ReceiptStore.saveRollback")(() =>
              Effect.succeed("rollback.json")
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
            forProfile: Effect.fn("WorkerDeployments.forProfile")(() =>
              Effect.succeed(cloudflare(world))
            ),
          })
        ),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("no-network-in-the-model"))
        )
      )
    )
  );

interface ModelWorker {
  live: Version;
  state: Version;
}

type Expected =
  | { readonly kind: "refused"; readonly workers: readonly string[] }
  | {
      readonly kind: "healthy";
      readonly uploads: number;
      readonly watch: "passed" | "rolled-back";
    };

const advanceModel = (
  model: Map<WorkerName, ModelWorker>,
  step: StepValue,
  uploadsSoFar: number
): Expected => {
  const stale = workers.filter((worker) => {
    const entry = model.get(worker);

    return (
      entry !== undefined &&
      entry.state.input === buildInput(worker, step.sha) &&
      entry.live.id !== entry.state.id
    );
  });

  if (stale.length > 0 && !step.redeployRolledBack) {
    return { kind: "refused", workers: stale };
  }

  const before = new Map(
    workers.map((worker) => [worker, model.get(worker)?.live])
  );

  let uploads = uploadsSoFar;

  for (const worker of workers) {
    const entry = model.get(worker);
    const input = buildInput(worker, step.sha);

    if (entry === undefined) {
      continue;
    }

    if (entry.state.input === input) {
      entry.live = entry.state;
    } else {
      uploads += 1;
      const version = { id: `${worker}-v${uploads}`, input };
      entry.live = version;
      entry.state = version;
    }
  }

  if (step.watch === "fail") {
    for (const worker of workers) {
      const entry = model.get(worker);
      const prior = before.get(worker);

      if (entry !== undefined && prior !== undefined) {
        entry.live = prior;
      }
    }
  }

  return {
    kind: "healthy",
    uploads,
    watch: step.watch === "pass" ? "passed" : "rolled-back",
  };
};

const replay = Effect.fn("replayRollbackRedeploy")(function* replay(
  history: readonly StepValue[]
) {
  const world = seeded();

  const model = new Map<WorkerName, ModelWorker>(
    workers.map((worker) => {
      const version = { id: `${worker}-v0`, input: buildInput(worker, "a") };

      return [worker, { live: version, state: version }];
    })
  );

  for (const step of history) {
    const recorded: WatchReceipt[] = [];
    const uploadsBefore = world.uploads;
    const liveBefore = new Map(world.live);
    const expected = advanceModel(model, step, uploadsBefore);

    const result: DeployVerdict = yield* runDeploy({
      allow: [],
      mode: "prod",
      profile: "fixture",
      redeployRolledBack: step.redeployRolledBack,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(DeployRunner, fakeRunner(world, step, recorded)),
          rollbackLayer(world),
          ConfigProvider.layer(ConfigProvider.fromUnknown({})),
          Approval.allowAll
        )
      )
    );

    if (expected.kind === "refused") {
      expect(result.outcome).toBe("refused");
      expect(result.reason).toBe("worker-live-version-differs-from-state");
      expect(result.resources).toStrictEqual(expected.workers);
      expect(deployReport("fixture", result, "verdict.json").fix).toContain(
        "--redeployRolledBack"
      );
      expect(world.uploads).toBe(uploadsBefore);
      expect(world.live).toStrictEqual(liveBefore);
      expect(recorded).toStrictEqual([]);
      continue;
    }

    expect(result.outcome).toBe("healthy");
    expect(world.uploads).toBe(expected.uploads);
    expect(recorded.map((receipt) => receipt.outcome)).toStrictEqual([
      expected.watch,
    ]);

    for (const worker of workers) {
      expect(world.live.get(worker)).toBe(model.get(worker)?.live.id);
      expect(world.state.get(worker)).toStrictEqual(model.get(worker)?.state);
    }
  }
});

describe("redeploying a rolled-back commit", () => {
  it.effect.prop(
    "a same-sha retry after a rollback refuses with the redeploy fix, and the flag restores the state version without uploading",
    { history: History },
    ({ history }) => replay(history),
    { arbitrary: { runs: 400 } }
  );

  it.effect(
    "the 2026-12-10 sequence: deploy, watch fails, rollback, retry, redeploy",
    () =>
      replay([
        { redeployRolledBack: false, sha: "b", watch: "fail" },
        { redeployRolledBack: false, sha: "b", watch: "pass" },
        { redeployRolledBack: true, sha: "b", watch: "pass" },
      ])
  );
});
