import { describe, expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import type { Verdict } from "@rat-stack/check-harness";
import { createEffectActor, join } from "@xstate/effect";
import { ConfigProvider, Effect, Layer, Runtime } from "effect";
import { getShortestPaths } from "xstate/graph";

import { DeployNotHealthy } from "../src/capabilities.js";
import { deployReport } from "../src/contracts.js";
import type {
  ApplyReceipt,
  DeployInput,
  RollbackReceipt,
} from "../src/contracts.js";
import { DeployRunner } from "../src/deploy-runner.js";
import { deployMachine } from "../src/machine.js";
import { classifyRows } from "../src/plan.js";
import { RollbackFailed } from "../src/rollback-failed.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import { passedWatchCheck, passingWatch } from "./fixtures/watch-fakes.js";

type ApplyKind = "rollback-point" | "first-deploy" | "no-prior-content";

type ChecksKind = "pass" | "fail" | "unknown";

type RollbackKind = "restored" | "failed" | "denied";

const input: DeployInput = { allow: [], mode: "prod", profile: "fixture" };

const rows = [{ action: "update" as const, resource: "Mischief" }];

const applied: Record<ApplyKind, ApplyReceipt> = {
  "first-deploy": {
    appliedAt: 0,
    contentGeneration: "next-generation",
    notUpdated: [],
    outcome: "applied",
    profile: "fixture",
    retainedOrphans: [],
    updated: ["Mischief"],
    versions: { Mischief: "next" },
  },
  "no-prior-content": {
    appliedAt: 0,
    contentGeneration: "next-generation",
    notUpdated: [],
    outcome: "applied",
    previousVersions: { Mischief: "prior" },
    profile: "fixture",
    retainedOrphans: [],
    updated: ["Mischief"],
    versions: { Mischief: "next" },
  },
  "rollback-point": {
    appliedAt: 0,
    contentGeneration: "next-generation",
    notUpdated: [],
    outcome: "applied",
    previousContentGeneration: "prior-generation",
    previousVersions: { Mischief: "prior" },
    profile: "fixture",
    retainedOrphans: [],
    updated: ["Mischief"],
    versions: { Mischief: "next" },
  },
};

const check = (kind: ChecksKind): Verdict => {
  const observed = {
    check: "execute-round-trip",
    counts: {},
    observedAt: 1,
    reason: "synthetic",
  };

  if (kind === "pass") {
    return {
      ...observed,
      control: 1,
      exitCode: 0,
      outcome: "passed",
      status: "green",
    };
  }

  if (kind === "fail") {
    return {
      ...observed,
      control: 1,
      exitCode: 2,
      outcome: "failed",
      status: "red",
    };
  }

  return {
    ...observed,
    control: 0,
    exitCode: 3,
    outcome: "errored",
    status: "hold",
  };
};

const rollbackReceipt = (
  outcome: RollbackReceipt["outcome"]
): RollbackReceipt => ({
  checks: [],
  completed: outcome === "failed" ? [] : ["Mischief"],
  observedAt: 0,
  operation: "rollback",
  outcome,
  profile: "fixture",
  source: {
    path: "last-apply.json",
    profile: "fixture",
    receipt: applied["rollback-point"],
  },
  targets: { Mischief: "prior" },
  versions: outcome === "failed" ? {} : { Mischief: "prior" },
});

const invokeId = (state: keyof typeof deployMachine.states) => {
  const id = deployMachine.states[state]?.invoke[0]?.id;

  if (id === undefined) {
    throw new Error(`${state} must invoke its step`);
  }

  return id;
};

const done = <A>(state: keyof typeof deployMachine.states, output: A) => ({
  actorId: invokeId(state),
  output,
  type: "xstate.done.actor",
});

const applyKinds: readonly ApplyKind[] = [
  "rollback-point",
  "first-deploy",
  "no-prior-content",
];

const checksKinds: readonly ChecksKind[] = ["pass", "fail", "unknown"];

const rollbackKinds: readonly RollbackKind[] = ["restored", "failed", "denied"];

type RollbackOutput =
  | { readonly kind: "restored"; readonly receipt: RollbackReceipt }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly receipt?: RollbackReceipt;
    };

const rollbackOutputs: Record<RollbackKind, RollbackOutput> = {
  denied: { kind: "failed", reason: "rollback-approval-denied" },
  failed: {
    kind: "failed",
    reason: "rollback-failed",
    receipt: rollbackReceipt("failed"),
  },
  restored: { kind: "restored", receipt: rollbackReceipt("healthy") },
};

const events = [
  done("source", { kind: "skipped" }),
  done("preflight", { kind: "ok", value: [] }),
  done("plan", {
    kind: "ok",
    value: {
      receipt: { ...applied["first-deploy"], outcome: "prepared" },
      rows,
    },
  }),
  done("classify", classifyRows(rows, [], false)),
  ...applyKinds.map((kind) =>
    done("apply", { kind: "ok", value: applied[kind] })
  ),
  ...checksKinds.map((kind) =>
    done("checks", { kind: "ok", value: [check(kind)] })
  ),
  ...rollbackKinds.map((kind) =>
    done("rollingBackChecks", rollbackOutputs[kind])
  ),
  done("watching", { kind: "ok", value: passedWatchCheck }),
  done("recordingWatch", { kind: "ok", value: "watch.json" }),
];

interface Route {
  readonly apply: ApplyKind;
  readonly checks: ChecksKind;
  readonly end: string;
  readonly rollback: RollbackKind | undefined;
}

const routeFrom = (
  path: ReturnType<typeof getShortestPaths<typeof deployMachine>>[number]
): Route => {
  const outputs = (state: keyof typeof deployMachine.states) =>
    path.steps.flatMap(({ event }) =>
      "actorId" in event &&
      event.actorId === invokeId(state) &&
      "output" in event
        ? [JSON.stringify(event.output)]
        : []
    );

  const pick = <K extends string>(
    state: keyof typeof deployMachine.states,
    kinds: readonly K[],
    outputOf: (kind: K) => object
  ) => {
    const [seen] = outputs(state);

    return kinds.find((kind) => JSON.stringify(outputOf(kind)) === seen);
  };

  const applyKind = pick("apply", applyKinds, (kind) => ({
    kind: "ok",
    value: applied[kind],
  }));

  const checksKind = pick("checks", checksKinds, (kind) => ({
    kind: "ok",
    value: [check(kind)],
  }));

  if (applyKind === undefined || checksKind === undefined) {
    throw new Error("every terminal route applies and checks once");
  }

  return {
    apply: applyKind,
    checks: checksKind,
    end: path.state.value,
    rollback: pick(
      "rollingBackChecks",
      rollbackKinds,
      (kind) => rollbackOutputs[kind]
    ),
  };
};

interface Expected {
  readonly end: string;
  readonly exitCode: number | undefined;
  readonly outcome: string;
  readonly reason: string | undefined;
  readonly rollback: string | undefined;
  readonly rollbackLoads: number;
}

const model = (route: Omit<Route, "end">): Expected => {
  if (route.checks === "pass") {
    return {
      end: "watched",
      exitCode: undefined,
      outcome: "healthy",
      reason: undefined,
      rollback: undefined,
      rollbackLoads: 0,
    };
  }

  const outcome = route.checks === "fail" ? "failed" : "unknown";
  const notHealthyExit = route.checks === "fail" ? 2 : 3;

  if (route.apply !== "rollback-point") {
    return {
      end: "verdict",
      exitCode: notHealthyExit,
      outcome,
      reason: "post-deploy-checks-no-rollback-point",
      rollback: "not-attempted",
      rollbackLoads: 0,
    };
  }

  if (route.rollback === "restored") {
    return {
      end: "checksRolledBack",
      exitCode: notHealthyExit,
      outcome,
      reason: "post-deploy-checks-rolled-back",
      rollback: "rolled-back",
      rollbackLoads: 1,
    };
  }

  return {
    end: "checksRollbackFailed",
    exitCode: 4,
    outcome,
    reason: "post-deploy-checks-rollback-failed",
    rollback: "rollback-failed",
    rollbackLoads: route.rollback === "denied" ? 0 : 1,
  };
};

const routes = () =>
  getShortestPaths(deployMachine, {
    events,
    input,
    limit: 500,
    stopWhen: (snapshot) => snapshot.status === "done",
    toState: (snapshot) => snapshot.status === "done",
  }).map((path) => ({ path, route: routeFrom(path) }));

const replay = Effect.fn("replayChecksRollbackRoute")(function* replay(
  route: Route
) {
  let rollbackLoads = 0;

  const runner = DeployRunner.of({
    ...passingWatch,
    apply: Effect.fn("DeployRunner.apply")(() =>
      Effect.succeed(applied[route.apply])
    ),
    checks: Effect.fn("DeployRunner.checks")(() =>
      Effect.succeed([check(route.checks)])
    ),
    plan: Effect.fn("DeployRunner.plan")(() =>
      Effect.succeed({
        receipt: { ...applied["first-deploy"], outcome: "prepared" as const },
        rows,
      })
    ),
    preflight: Effect.fn("DeployRunner.preflight")(() => Effect.succeed([])),
    source: Effect.fn("DeployRunner.source")(() =>
      Effect.die("source-is-skipped-without-expect-sha")
    ),
  });

  const rollbacks = RollbackRunner.of({
    check: Effect.fn("RollbackRunner.check")(() =>
      Effect.succeed(rollbackReceipt("healthy"))
    ),
    load: Effect.fn("RollbackRunner.load")(() =>
      Effect.sync(() => {
        rollbackLoads += 1;

        return {
          path: "last-apply.json",
          profile: "fixture",
          receipt: applied["rollback-point"],
        };
      })
    ),
    record: Effect.fn("RollbackRunner.record")((receipt) =>
      Effect.succeed(receipt)
    ),
    restore: Effect.fn("RollbackRunner.restore")(function* restore() {
      if (route.rollback === "failed") {
        return yield* new RollbackFailed({
          receipt: rollbackReceipt("failed"),
        });
      }

      return rollbackReceipt("restored");
    }),
  });

  const actor = yield* createEffectActor(deployMachine, { input }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(DeployRunner, runner),
        Layer.succeed(RollbackRunner, rollbacks),
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
        route.rollback === "denied" ? Approval.denyAll : Approval.allowAll
      )
    )
  );

  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Machine-level errors remain defects; the route checks explicit terminal states.
  const verdict = yield* join(actor).pipe(Effect.orDie);

  return {
    end: actor.getSnapshot().value,
    rollbackLoads,
    verdict,
  };
}, Effect.scoped);

describe("unhealthy checks roll back", () => {
  it.effect(
    "every shortest route to a terminal state matches the real actor and the independent model",
    () =>
      Effect.gen(function* test() {
        const found = routes();

        const ends = new Set(found.map(({ route }) => route.end));

        expect(ends).toStrictEqual(
          new Set([
            "watched",
            "verdict",
            "checksRolledBack",
            "checksRollbackFailed",
          ])
        );

        for (const { path, route } of found) {
          const expected = model(route);
          const real = yield* replay(route);
          const report = deployReport("fixture", real.verdict, "verdict.json");

          expect(route.end).toBe(expected.end);
          expect(real.end).toBe(expected.end);
          expect(real.verdict).toStrictEqual(path.state.context.verdict);
          expect(real.verdict.outcome).toBe(expected.outcome);
          expect(real.verdict.reason).toBe(expected.reason);
          expect(real.verdict.rollback?.outcome).toBe(expected.rollback);
          expect(real.verdict.checks).toStrictEqual([check(route.checks)]);
          expect(real.rollbackLoads).toBe(expected.rollbackLoads);
          expect(report.rollback?.outcome).toBe(expected.rollback);

          expect(report.rollback?.receipt !== undefined).toBe(
            real.verdict.rollback?.receipt !== undefined
          );

          if (report.rollback?.receipt !== undefined) {
            expect(report.rollback.receipt).toBe(
              ".rat/deploy/fixture/last-rollback.json"
            );
          }

          if (expected.exitCode === undefined) {
            expect(real.verdict.outcome).toBe("healthy");
            continue;
          }

          expect(report.fix).toBeDefined();

          expect(new DeployNotHealthy({ report })[Runtime.errorExitCode]).toBe(
            expected.exitCode
          );
        }

        const covered = new Set(
          found.map(({ route }) =>
            [route.apply, route.checks, route.rollback ?? "none"].join("/")
          )
        );

        for (const apply of applyKinds) {
          for (const checks of checksKinds) {
            const rollbacks =
              checks !== "pass" && apply === "rollback-point"
                ? rollbackKinds
                : ["none"];

            for (const rollback of rollbacks) {
              expect(covered).toContain([apply, checks, rollback].join("/"));
            }
          }
        }
      })
  );
});
