import { describe, expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import type { Verdict } from "@rat-stack/check-harness";
import { ConfigProvider, Effect, Layer, Option, Ref, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { summarizeApply } from "../src/apply-receipt.js";
import { deployReport } from "../src/contracts.js";
import type {
  ApplyReceipt,
  DeployInput,
  DeployVerdict,
  WorkerDrift,
} from "../src/contracts.js";
import { DeployRunner } from "../src/deploy-runner.js";
import {
  driverRedeployMessage,
  driverRollbackMessage,
} from "../src/deployment-session.js";
import {
  captureRollbackPoint,
  planWorkers,
  preserveApplyEvidence,
} from "../src/local.js";
import type { PersistedWorker, WorkerRow } from "../src/local.js";
import { runDeploy } from "../src/machine.js";
import { ReceiptStore } from "../src/receipt-store.js";
import { RollbackRefused } from "../src/rollback-refused.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import type { WatchReceipt } from "../src/watch-receipt.js";
import { WorkerDeployments } from "../src/worker-deployments.js";
import { redeployStateVersions } from "../src/worker-drift.js";
import { readWorkerVersionSet } from "../src/worker-version-readback.js";
import { CloudflareFake } from "./fixtures/cloudflare-fake.js";

const Sha = Schema.Literals(["a", "b", "c"]);

const Step = Schema.Struct({
  mode: Schema.Literals(["plan", "prod"]),
  pinned: Schema.Boolean,
  redeployRolledBack: Schema.Boolean,
  restoreFails: Schema.Boolean,
  sha: Sha,
  watch: Schema.Literals(["pass", "fail"]),
});

type StepValue = typeof Step.Type;

const History = Schema.Array(Step).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8)
);

interface WorkerSpec {
  readonly fqn: string;
  readonly name: "Website" | "Mischief";
  readonly recordsVersion: boolean;
  readonly worker: string;
}

const website: WorkerSpec = {
  fqn: "RatStack/prod/Website",
  name: "Website",
  recordsVersion: true,
  worker: "ratstack-prod-website",
};

const mischief: WorkerSpec = {
  fqn: "RatStack/prod/Mischief",
  name: "Mischief",
  recordsVersion: false,
  worker: "ratstack-prod-mischief",
};

const workers = [website, mischief] as const;

const buildInput = (spec: WorkerSpec, sha: string) =>
  spec.name === "Mischief" && sha !== "c"
    ? "mischief-ab"
    : `${spec.name}-${sha}`;

const quickPoll = { deadlineMs: 0, initialDelayMs: 1, maximumDelayMs: 1 };

interface StateRow {
  readonly id: string;
  readonly input: string;
}

interface World {
  readonly built: Map<string, string>;
  readonly cloudflare: CloudflareFake;
  lastApply: ApplyReceipt | undefined;
  readonly state: Map<string, StateRow>;
  uploads: number;
}

const seeded = (): World => {
  const world: World = {
    built: new Map(),
    cloudflare: new CloudflareFake(),
    lastApply: undefined,
    state: new Map(),
    uploads: 0,
  };

  for (const spec of workers) {
    const id = `${spec.name}-v0`;
    const input = buildInput(spec, "a");
    world.built.set(id, input);
    world.cloudflare.upload(spec.worker, id);
    world.state.set(spec.fqn, { id, input });
  }

  const seededVersions = Object.fromEntries(
    workers.map((spec) => [spec.worker, `${spec.name}-v0`])
  );

  world.lastApply = {
    notUpdated: [],
    outcome: "applied",
    previousVersions: seededVersions,
    profile: "fixture",
    retainedOrphans: [],
    updated: [],
    versions: seededVersions,
  };

  return world;
};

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

const readState = (world: World) => (fqn: string) =>
  Effect.sync((): PersistedWorker | undefined => {
    const spec = workers.find((candidate) => candidate.fqn === fqn);
    const row = world.state.get(fqn);

    return spec === undefined || row === undefined
      ? undefined
      : {
          versionId: spec.recordsVersion ? row.id : undefined,
          workerName: spec.worker,
        };
  });

const fakeRunner = (
  world: World,
  step: StepValue,
  recorded: WatchReceipt[]
) => {
  const rows = (): readonly WorkerRow[] =>
    workers.map((spec) => ({
      action:
        world.state.get(spec.fqn)?.input === buildInput(spec, step.sha)
          ? "noop"
          : "update",
      fqn: spec.fqn,
    }));

  let planned: readonly WorkerDrift[] = [];

  return DeployRunner.of({
    apply: Effect.fn("DeployRunner.apply")(function* apply(input) {
      const session = yield* world.cloudflare.session(driverRedeployMessage);
      const completed = yield* Ref.make<readonly string[]>([]);
      const previousVersions = yield* Ref.make<Record<string, string>>({});
      const targetVersions = yield* Ref.make<Record<string, string>>({});
      const targets = input.redeployRolledBack === true ? planned : [];
      const planRows = rows();

      const pending = [
        ...planRows.flatMap((row) => (row.action === "noop" ? [] : [row.fqn])),
        ...targets.map((target) => target.resource),
      ];

      const body = Effect.gen(function* applyBody() {
        const { previousVersions: prior, steadyVersions } =
          yield* captureRollbackPoint(
            planRows,
            readState(world),
            session,
            new Set(targets.map((target) => target.resource))
          );

        const intendedVersions = {
          ...steadyVersions,
          ...Object.fromEntries(
            targets.map((target) => [target.worker, target.stateVersion])
          ),
        };

        yield* Ref.set(previousVersions, prior);
        yield* Ref.set(targetVersions, intendedVersions);

        world.lastApply = {
          contentGeneration: step.sha,
          notUpdated: pending,
          outcome: "prepared",
          previousVersions: prior,
          profile: "fixture",
          retainedOrphans: [],
          targetVersions: intendedVersions,
          updated: [],
          versions: {},
        };

        for (const spec of workers) {
          if (
            planRows.find((row) => row.fqn === spec.fqn)?.action === "update"
          ) {
            world.uploads += 1;
            const id = `${spec.name}-v${world.uploads}`;
            const built = buildInput(spec, step.sha);
            world.built.set(id, built);
            world.cloudflare.upload(spec.worker, id);
            world.state.set(spec.fqn, { id, input: built });
            yield* Ref.update(completed, (done) => [...done, spec.fqn]);
          }
        }

        if (step.restoreFails) {
          world.cloudflare.failWrites.add(mischief.worker);
        }

        const redeployed = yield* redeployStateVersions(targets, session, {
          ...quickPoll,
          onRestored: (resource) =>
            Ref.update(completed, (done) => [...done, resource]),
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              world.cloudflare.failWrites.clear();
            })
          )
        );

        const readback = yield* readWorkerVersionSet(
          workers.flatMap((spec) => {
            const action =
              planRows.find((row) => row.fqn === spec.fqn)?.action ?? "noop";

            return action === "noop" &&
              !targets.some((target) => target.resource === spec.fqn)
              ? []
              : [{ action, attributes: { workerName: spec.worker } }];
          }),
          prior,
          session.current,
          quickPoll,
          redeployed.versions
        );

        return {
          ...summarizeApply(
            pending,
            yield* Ref.get(completed),
            "success",
            [],
            redeployed.confirmedWithoutWrite
          ),
          appliedAt: 1,
          contentGeneration: step.sha,
          previousVersions: prior,
          targetVersions: intendedVersions,
          untouched: Object.keys(steadyVersions),
          versionReadbacks: readback.checks,
          versions: { ...steadyVersions, ...readback.versions },
        } satisfies ApplyReceipt;
      });

      const receipt = yield* body.pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* preserve() {
            return yield* preserveApplyEvidence(cause, {
              completed: yield* Ref.get(completed),
              contentGeneration: Option.some(step.sha),
              pending,
              previousVersions: yield* Ref.get(previousVersions),
              retainedOrphans: [],
              targetVersions: yield* Ref.get(targetVersions),
            });
          })
        ),
        Effect.map((value): ApplyReceipt => ({ ...value, profile: "fixture" }))
      );

      world.lastApply = receipt;

      return receipt;
    }),
    checks: Effect.fn("DeployRunner.checks")((receipt) =>
      Effect.sync(() => [
        verdict(
          "content-version",
          workers.every(
            (spec) =>
              world.built.get(world.cloudflare.live(spec.worker) ?? "") ===
              buildInput(spec, receipt.contentGeneration ?? "")
          )
        ),
        ...Object.entries(receipt.versions).flatMap(([worker, version]) =>
          (receipt.untouched ?? []).includes(worker)
            ? []
            : verdict(
                `worker-version:${worker}`,
                world.cloudflare.live(worker) === version
              )
        ),
      ])
    ),
    plan: Effect.fn("DeployRunner.plan")(function* plan(input) {
      const session = yield* world.cloudflare.session(driverRedeployMessage);
      const planRows = rows();

      const { drift, warnings } = yield* planWorkers(
        planRows,
        readState(world),
        session,
        input.redeployRolledBack === true,
        world.lastApply
      );

      planned = drift;

      return {
        drift,
        receipt: {
          contentGeneration: step.sha,
          notUpdated: [],
          outcome: "prepared" as const,
          retainedOrphans: [],
          updated: [],
          versions: {},
        },
        rows: planRows.map((row) => ({
          action:
            row.action === "noop" ? ("noop" as const) : ("update" as const),
          resource: row.fqn,
        })),
        warnings,
      };
    }),
    preflight: Effect.fn("DeployRunner.preflight")(() => Effect.succeed([])),
    recordWatch: Effect.fn("DeployRunner.recordWatch")((receipt) =>
      Effect.sync(() => {
        recorded.push(receipt);

        return "watch.json";
      })
    ),
    source: Effect.fn("DeployRunner.source")(() =>
      Effect.succeed({ changed: [], head: step.sha.repeat(40) })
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
                ([worker, version]) => world.cloudflare.live(worker) === version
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
              world.cloudflare.session(driverRollbackMessage)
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
  live: string;
  state: string;
  stateInput: string;
}

type Expected =
  | {
      readonly kind: "refused";
      readonly reason: string;
      readonly resources: readonly string[] | undefined;
    }
  | { readonly kind: "planned" }
  | {
      readonly keys: readonly string[];
      readonly kind: "apply-failed";
      readonly outcome: "partial" | "failed";
      readonly reason: string;
    }
  | { readonly kind: "healthy"; readonly watch: "passed" | "rolled-back" };

interface Model {
  readonly workers: Map<string, ModelWorker>;
  uploads: number;
}

const advance = (model: Model, step: StepValue): Expected => {
  if (step.redeployRolledBack && !step.pinned) {
    return {
      kind: "refused",
      reason: "redeploy-requires-expect-sha",
      resources: undefined,
    };
  }

  const entry = (spec: WorkerSpec) => {
    const found = model.workers.get(spec.fqn);

    if (found === undefined) {
      throw new Error(`model has no ${spec.fqn}`);
    }

    return found;
  };

  const noop = (spec: WorkerSpec) =>
    entry(spec).stateInput === buildInput(spec, step.sha);

  const drifted = workers.filter(
    (spec) => noop(spec) && entry(spec).live !== entry(spec).state
  );

  if (drifted.length > 0 && !step.redeployRolledBack) {
    return {
      kind: "refused",
      reason: "worker-live-version-differs-from-state",
      resources: drifted.map((spec) => spec.fqn),
    };
  }

  if (step.mode === "plan") {
    return { kind: "planned" };
  }

  const prior = new Map(workers.map((spec) => [spec.fqn, entry(spec).live]));
  let mutated = false;

  for (const spec of workers) {
    if (!noop(spec)) {
      model.uploads += 1;
      const id = `${spec.name}-v${model.uploads}`;
      Object.assign(entry(spec), {
        live: id,
        state: id,
        stateInput: buildInput(spec, step.sha),
      });
      mutated = true;
    }
  }

  for (const spec of drifted) {
    if (spec === mischief && step.restoreFails) {
      return {
        keys: [mischief.worker],
        kind: "apply-failed",
        outcome: mutated ? "partial" : "failed",
        reason: "state-version-redeploy-refused",
      };
    }

    entry(spec).live = entry(spec).state;
    mutated = true;
  }

  if (step.watch === "fail") {
    for (const spec of workers) {
      entry(spec).live = prior.get(spec.fqn) ?? entry(spec).live;
    }
  }

  return {
    kind: "healthy",
    watch: step.watch === "pass" ? "passed" : "rolled-back",
  };
};

const runStep = Effect.fn("runRollbackRedeployStep")(function* runStep(
  world: World,
  step: StepValue,
  recorded: WatchReceipt[]
) {
  const base: DeployInput = {
    allow: [],
    mode: step.mode,
    profile: "fixture",
    redeployRolledBack: step.redeployRolledBack,
  };

  const result: DeployVerdict = yield* runDeploy(
    step.pinned ? { ...base, expectSha: step.sha.repeat(40) } : base
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(DeployRunner, fakeRunner(world, step, recorded)),
        rollbackLayer(world),
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
        Approval.allowAll
      )
    )
  );

  return { report: deployReport("fixture", result, "verdict.json"), result };
});

const replay = Effect.fn("replayRollbackRedeploy")(function* replay(
  history: readonly StepValue[]
) {
  const world = seeded();

  const model: Model = {
    uploads: 0,
    workers: new Map(
      workers.map((spec) => [
        spec.fqn,
        {
          live: `${spec.name}-v0`,
          state: `${spec.name}-v0`,
          stateInput: buildInput(spec, "a"),
        },
      ])
    ),
  };

  for (const step of history) {
    const recorded: WatchReceipt[] = [];
    const writesBefore = world.cloudflare.writes.length;
    const uploadsBefore = world.uploads;
    const expected = advance(model, step);

    const { report, result } = yield* runStep(world, step, recorded);

    expect(result.warnings ?? []).toStrictEqual([]);

    if (expected.kind === "refused" || expected.kind === "planned") {
      expect(result.outcome).toBe(
        expected.kind === "refused" ? "refused" : "planned"
      );

      if (expected.kind === "refused") {
        expect(result.reason).toBe(expected.reason);
        expect(result.resources).toStrictEqual(expected.resources);
        expect(report.fix).toContain("--expectSha");
      }

      expect(world.cloudflare.writes.length).toBe(writesBefore);
      expect(world.uploads).toBe(uploadsBefore);
      expect(recorded).toStrictEqual([]);
    } else if (expected.kind === "apply-failed") {
      expect(result.outcome).toBe(expected.outcome);
      expect(result.reason).toBe(expected.reason);
      expect(result.keys).toStrictEqual(expected.keys);
      expect(report.fix).toBeDefined();
      expect(report.rollbackReceipt !== undefined).toBe(
        expected.outcome === "partial"
      );
      expect(recorded).toStrictEqual([]);
    } else {
      expect(result.outcome).toBe("healthy");
      expect(recorded.map((receipt) => receipt.outcome)).toStrictEqual([
        expected.watch,
      ]);
    }

    expect(world.uploads).toBe(model.uploads);

    for (const spec of workers) {
      expect(world.cloudflare.live(spec.worker)).toBe(
        model.workers.get(spec.fqn)?.live
      );
      expect(world.state.get(spec.fqn)?.id).toBe(
        model.workers.get(spec.fqn)?.state
      );
    }
  }
});

describe("redeploying a rolled-back commit", () => {
  it.effect.prop(
    "a same-sha retry after a rollback refuses with the redeploy fix, the flag restores state versions without uploading, and a failed restore keeps its evidence",
    { history: History },
    ({ history }) => replay(history),
    { arbitrary: { runs: 300 } }
  );

  it.effect(
    "the 2026-12-10 sequence: deploy, watch fails, rollback, retry, plan, redeploy",
    () =>
      replay([
        {
          mode: "prod",
          pinned: true,
          redeployRolledBack: false,
          restoreFails: false,
          sha: "c",
          watch: "fail",
        },
        {
          mode: "prod",
          pinned: true,
          redeployRolledBack: false,
          restoreFails: false,
          sha: "c",
          watch: "pass",
        },
        {
          mode: "plan",
          pinned: true,
          redeployRolledBack: true,
          restoreFails: false,
          sha: "c",
          watch: "pass",
        },
        {
          mode: "prod",
          pinned: true,
          redeployRolledBack: true,
          restoreFails: false,
          sha: "c",
          watch: "pass",
        },
      ])
  );
});

const handRolledBack = () => {
  const world = seeded();
  world.cloudflare.deployments.set(mischief.worker, []);
  world.cloudflare.upload(mischief.worker, "Mischief-old");
  world.cloudflare.upload(mischief.worker, "Mischief-v0");
  world.cloudflare.manualRollback(mischief.worker, "Mischief-old");

  return world;
};

const unproven = {
  reason: "worker-drift-unproven",
  resource: mischief.fqn,
  worker: mischief.worker,
} as const;

describe("warnings reach the report", () => {
  it.effect(
    "a hand rollback the driver cannot prove is listed with its fix, and the flag leaves it alone",
    () =>
      Effect.gen(function* test() {
        const world = handRolledBack();
        const recorded: WatchReceipt[] = [];

        const { report, result } = yield* runStep(
          world,
          {
            mode: "plan",
            pinned: true,
            redeployRolledBack: true,
            restoreFails: false,
            sha: "a",
            watch: "pass",
          },
          recorded
        );

        expect(result.outcome).toBe("planned");
        expect(result.resources).toBeUndefined();
        expect(result.warnings).toStrictEqual([unproven]);
        expect(report.warnings?.map((warning) => warning.reason)).toStrictEqual(
          ["worker-drift-unproven"]
        );
        expect(report.warnings?.[0]?.fix).toContain("by hand");
      })
  );

  it.effect(
    "a refused plan keeps its resources and the other Workers' warnings",
    () =>
      Effect.gen(function* test() {
        const world = handRolledBack();
        world.cloudflare.upload(website.worker, "Website-hotfix");

        const { report, result } = yield* runStep(
          world,
          {
            mode: "plan",
            pinned: true,
            redeployRolledBack: false,
            restoreFails: false,
            sha: "a",
            watch: "pass",
          },
          []
        );

        expect(result.outcome).toBe("refused");
        expect(result.reason).toBe("worker-live-version-out-of-band");
        expect(result.resources).toStrictEqual([website.fqn]);
        expect(result.warnings).toStrictEqual([unproven]);
        expect(report.warnings?.[0]?.fix).toContain("by hand");
        expect(report.fix).toContain("pnpm deploy:plan");
      })
  );
});
