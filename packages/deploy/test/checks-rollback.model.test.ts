import { describe, expect, it } from "@effect/vitest";
import { Approval, ApprovalDenied } from "@rat-stack/capability/approval";
import type { Verdict } from "@rat-stack/check-harness";
import { createEffectActor, join } from "@xstate/effect";
import {
  ConfigProvider,
  Effect,
  Fiber,
  Layer,
  Runtime,
  Scope,
  Exit,
} from "effect";
import { TestClock } from "effect/testing";
import { getShortestPaths } from "xstate/graph";

import { DeployNotHealthy } from "../src/capabilities.js";
import { deployReport } from "../src/contracts.js";
import type {
  ApplyReceipt,
  DeployInput,
  RollbackReceipt,
} from "../src/contracts.js";
import { DeployRunner } from "../src/deploy-runner.js";
import { deployMachine, runDeploy } from "../src/machine.js";
import { classifyRows } from "../src/plan.js";
import { recoveryHint } from "../src/recovery-hint.js";
import { RollbackFailed } from "../src/rollback-failed.js";
import { RollbackRefused } from "../src/rollback-refused.js";
import { RollbackRunner } from "../src/rollback-runner.js";
import { lingeringWatchHost, WatchHost } from "../src/watch-host.js";
import { passedWatchCheck } from "./fixtures/watch-fakes.js";

type ApplyKind =
  | "rollback-point"
  | "no-prior-content"
  | "first-deploy"
  | "no-worker-changed";

type ChecksKind = "pass" | "fail" | "unknown" | "empty";

type RollbackKind =
  | "restored"
  | "restore-failed"
  | "denied"
  | "receipt-refused"
  | "other-apply"
  | "crash"
  | "qualified-failed"
  | "qualified-unknown"
  | "unrecorded";

const input: DeployInput = { allow: [], mode: "prod", profile: "fixture" };

const rows = [{ action: "update" as const, resource: "Mischief" }];

const appliedBase = {
  appliedAt: 7,
  contentGeneration: "next-generation",
  notUpdated: [],
  outcome: "applied",
  profile: "fixture",
  retainedOrphans: [],
  updated: ["Mischief"],
  versions: { Mischief: "next" },
} satisfies ApplyReceipt;

const applied: Record<ApplyKind, ApplyReceipt> = {
  "first-deploy": appliedBase,
  "no-prior-content": {
    ...appliedBase,
    previousVersions: { Mischief: "prior" },
  },
  "no-worker-changed": {
    ...appliedBase,
    previousContentGeneration: "prior-generation",
    previousVersions: { Mischief: "next" },
    updated: [],
  },
  "rollback-point": {
    ...appliedBase,
    previousContentGeneration: "prior-generation",
    previousVersions: { Mischief: "prior" },
  },
};

const check = (kind: "pass" | "fail" | "unknown"): Verdict => {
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

const checksFor = (kind: ChecksKind): readonly Verdict[] =>
  kind === "empty" ? [] : [check(kind)];

const rollbackReceipt = (
  outcome: RollbackReceipt["outcome"],
  completed: readonly string[] = ["Mischief"]
): RollbackReceipt => ({
  checks: [],
  completed: [...completed],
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
  versions: completed.length === 0 ? {} : { Mischief: "prior" },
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
  "no-prior-content",
  "first-deploy",
  "no-worker-changed",
];

const checksKinds: readonly ChecksKind[] = ["pass", "fail", "unknown", "empty"];

const rollbackKinds: readonly RollbackKind[] = [
  "restored",
  "restore-failed",
  "denied",
  "receipt-refused",
  "other-apply",
  "crash",
  "qualified-failed",
  "qualified-unknown",
  "unrecorded",
];

type RollbackOutput =
  | { readonly kind: "restored"; readonly receipt: RollbackReceipt }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly receipt?: RollbackReceipt;
      readonly recorded?: false;
    };

const rollbackOutputs: Record<RollbackKind, RollbackOutput> = {
  crash: { kind: "failed", reason: "rollback-crashed" },
  denied: { kind: "failed", reason: "rollback-approval-denied" },
  "other-apply": { kind: "failed", reason: "recovery-receipt-not-this-apply" },
  "qualified-failed": {
    kind: "failed",
    reason: "rollback-failed",
    receipt: rollbackReceipt("failed"),
  },
  "qualified-unknown": {
    kind: "failed",
    reason: "rollback-unknown",
    receipt: rollbackReceipt("unknown"),
  },
  "receipt-refused": {
    kind: "failed",
    reason: "recovery-receipt-unavailable-or-invalid",
  },
  "restore-failed": {
    kind: "failed",
    reason: "rollback-failed",
    receipt: rollbackReceipt("failed", []),
  },
  restored: { kind: "restored", receipt: rollbackReceipt("healthy") },
  unrecorded: {
    kind: "failed",
    reason: "rollback-unknown",
    receipt: rollbackReceipt("unknown"),
    recorded: false,
  },
};

const events = [
  done("source", { kind: "skipped" }),
  done("preflight", { kind: "ok", value: [] }),
  done("plan", {
    kind: "ok",
    value: { receipt: { ...appliedBase, outcome: "prepared" }, rows },
  }),
  done("classify", classifyRows(rows, [], false)),
  ...applyKinds.map((kind) =>
    done("apply", { kind: "ok", value: applied[kind] })
  ),
  ...checksKinds.map((kind) =>
    done("checks", { kind: "ok", value: checksFor(kind) })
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
    value: checksFor(kind),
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
  readonly attempted: boolean;
  readonly end: string;
  readonly exitCode: number | undefined;
  readonly hint: boolean;
  readonly outcome: string;
  readonly reason: string | undefined;
  readonly rollback: string | undefined;
  readonly rollbackReason: string | undefined;
}

const reasonOf = (kind: RollbackKind) => {
  const output = rollbackOutputs[kind];

  return output.kind === "failed" ? output.reason : undefined;
};

const hasPriorVersions = (kind: ApplyKind) =>
  Object.keys(applied[kind].previousVersions ?? {}).length > 0;

const model = (route: Omit<Route, "end">): Expected => {
  if (route.checks === "pass") {
    return {
      attempted: false,
      end: "watched",
      exitCode: undefined,
      hint: false,
      outcome: "healthy",
      reason: undefined,
      rollback: undefined,
      rollbackReason: undefined,
    };
  }

  if (route.checks !== "fail") {
    return {
      attempted: false,
      end: "verdict",
      exitCode: 3,
      hint: hasPriorVersions(route.apply),
      outcome: "unknown",
      reason: "post-deploy-checks-held",
      rollback: "not-attempted",
      rollbackReason: "checks-unknown-hold",
    };
  }

  if (route.apply === "first-deploy" || route.apply === "no-worker-changed") {
    return {
      attempted: false,
      end: "verdict",
      exitCode: 2,
      hint: hasPriorVersions(route.apply),
      outcome: "failed",
      reason: "post-deploy-checks-no-rollback-point",
      rollback: "not-attempted",
      rollbackReason:
        route.apply === "first-deploy"
          ? "apply-receipt-has-no-prior-versions"
          : "no-worker-version-changed",
    };
  }

  if (route.rollback === "restored") {
    return {
      attempted: true,
      end: "checksRolledBack",
      exitCode: 2,
      hint: false,
      outcome: "failed",
      reason: "post-deploy-checks-rolled-back",
      rollback: "rolled-back",
      rollbackReason: undefined,
    };
  }

  return {
    attempted: true,
    end: "checksRollbackFailed",
    exitCode: 4,
    hint: true,
    outcome: "failed",
    reason: "post-deploy-checks-rollback-failed",
    rollback: "rollback-failed",
    rollbackReason:
      route.rollback === undefined ? undefined : reasonOf(route.rollback),
  };
};

const routes = () =>
  getShortestPaths(deployMachine, {
    events,
    input,
    limit: 2000,
    stopWhen: (snapshot) => snapshot.status === "done",
    toState: (snapshot) => snapshot.status === "done",
  }).map((path) => ({ path, route: routeFrom(path) }));

interface Fakes {
  readonly approvals: string[];
  readonly loads: string[];
  readonly watches: string[];
}

const services = (route: Omit<Route, "end">, fakes: Fakes, delayMs = 0) => {
  const runner = DeployRunner.of({
    apply: Effect.fn("DeployRunner.apply")(() =>
      Effect.succeed(applied[route.apply])
    ),
    checks: Effect.fn("DeployRunner.checks")(() =>
      Effect.succeed(checksFor(route.checks))
    ),
    plan: Effect.fn("DeployRunner.plan")(() =>
      Effect.succeed({
        receipt: { ...appliedBase, outcome: "prepared" as const },
        rows,
      })
    ),
    preflight: Effect.fn("DeployRunner.preflight")(() => Effect.succeed([])),
    recordWatch: Effect.fn("DeployRunner.recordWatch")(() =>
      Effect.sync(() => {
        fakes.watches.push("record");

        return "watch.json";
      })
    ),
    source: Effect.fn("DeployRunner.source")(() =>
      Effect.die("source-is-skipped-without-expect-sha")
    ),
    watch: Effect.fn("DeployRunner.watch")(() =>
      Effect.sync(() => {
        fakes.watches.push("watch");

        return passedWatchCheck;
      })
    ),
  });

  const qualified = (receipt: RollbackReceipt): RollbackReceipt => {
    if (route.rollback === "qualified-failed") {
      return { ...receipt, outcome: "failed" };
    }

    return route.rollback === "qualified-unknown"
      ? { ...receipt, outcome: "unknown" }
      : { ...receipt, outcome: "healthy" };
  };

  const rollbacks = RollbackRunner.of({
    check: Effect.fn("RollbackRunner.check")((receipt) =>
      Effect.succeed(qualified(receipt))
    ),
    load: Effect.fn("RollbackRunner.load")(() =>
      Effect.suspend(() => {
        fakes.loads.push(route.apply);

        if (route.rollback === "receipt-refused") {
          return Effect.fail(
            new RollbackRefused({
              reason: "recovery-receipt-unavailable-or-invalid",
            })
          );
        }

        const receipt =
          route.rollback === "other-apply"
            ? { ...applied[route.apply], appliedAt: 99 }
            : applied[route.apply];

        return Effect.succeed({
          path: "last-apply.json",
          profile: "fixture",
          receipt,
        });
      })
    ),
    record: Effect.fn("RollbackRunner.record")(function* record(receipt) {
      if (route.rollback === "unrecorded") {
        return yield* new RollbackFailed({
          receipt: { ...receipt, outcome: "unknown" },
          recorded: false,
        });
      }

      return receipt;
    }),
    restore: Effect.fn("RollbackRunner.restore")(function* restore() {
      yield* Effect.sleep(delayMs);

      if (route.rollback === "crash") {
        return yield* Effect.die("private-rollback-defect");
      }

      if (route.rollback === "restore-failed") {
        return yield* new RollbackFailed({
          receipt: rollbackReceipt("failed", []),
        });
      }

      return rollbackReceipt("restored");
    }),
  });

  const approval = Approval.of({
    approve: Effect.fn("Approval.approve")((capabilityName, request) =>
      Effect.sync(() =>
        fakes.approvals.push(JSON.stringify([capabilityName, request]))
      ).pipe(
        Effect.andThen(
          route.rollback === "denied"
            ? Effect.fail(
                new ApprovalDenied({
                  capabilityName,
                  reason: "Approval is required",
                })
              )
            : Effect.void
        )
      )
    ),
  });

  return Layer.mergeAll(
    Layer.succeed(DeployRunner, runner),
    Layer.succeed(RollbackRunner, rollbacks),
    Layer.succeed(Approval, approval),
    ConfigProvider.layer(ConfigProvider.fromUnknown({}))
  );
};

const replay = Effect.fn("replayChecksRollbackRoute")(function* replay(
  route: Route
) {
  const fakes: Fakes = { approvals: [], loads: [], watches: [] };

  const actor = yield* createEffectActor(deployMachine, { input }).pipe(
    Effect.provide(services(route, fakes))
  );

  // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Machine-level errors remain defects; the route checks explicit terminal states.
  const verdict = yield* join(actor).pipe(Effect.orDie);

  return { end: actor.getSnapshot().value, fakes, verdict };
}, Effect.scoped);

describe("unhealthy checks roll back", () => {
  it.effect(
    "every shortest route to a terminal state matches the real actor and the independent model",
    () =>
      Effect.gen(function* test() {
        const found = routes();

        expect(new Set(found.map(({ route }) => route.end))).toStrictEqual(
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
          expect(real.verdict.rollback?.reason).toBe(expected.rollbackReason);
          expect(real.verdict.checks).toStrictEqual(checksFor(route.checks));
          expect(report.rollback?.outcome).toBe(expected.rollback);
          expect(JSON.stringify(real.verdict)).not.toContain(
            "private-rollback-defect"
          );

          expect(real.fakes.approvals).toStrictEqual(
            expected.attempted
              ? [
                  JSON.stringify([
                    "deployRollback",
                    { profile: "fixture", trigger: "post-deploy-checks" },
                  ]),
                ]
              : []
          );
          expect(real.fakes.loads).toHaveLength(
            expected.attempted && route.rollback !== "denied" ? 1 : 0
          );
          expect(real.fakes.watches).toStrictEqual(
            expected.end === "watched" ? ["watch", "record"] : []
          );

          expect(report.rollback?.receipt !== undefined).toBe(
            real.verdict.rollback?.receipt !== undefined &&
              route.rollback !== "unrecorded"
          );

          if (expected.exitCode === undefined) {
            continue;
          }

          const hint = recoveryHint(report);
          expect(hint !== undefined).toBe(expected.hint);

          if (hint !== undefined) {
            expect(hasPriorVersions(route.apply)).toBe(true);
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
            const attempted =
              checks === "fail" &&
              (apply === "rollback-point" || apply === "no-prior-content");

            for (const rollback of attempted ? rollbackKinds : ["none"]) {
              expect(covered).toContain([apply, checks, rollback].join("/"));
            }
          }
        }
      })
  );

  it.effect(
    "the deploy command waits for the rollback, then leaves no watch pending and writes no watch receipt",
    () =>
      Effect.gen(function* lingeringHost() {
        const fakes: Fakes = { approvals: [], loads: [], watches: [] };
        const scope = yield* Scope.make();
        const host = yield* Layer.buildWithScope(lingeringWatchHost, scope);

        const route = {
          apply: "rollback-point",
          checks: "fail",
          rollback: "restored",
        } as const;

        const deploying = yield* runDeploy(input).pipe(
          Effect.provide(services(route, fakes, 300_000)),
          Effect.provideContext(host),
          Effect.forkChild
        );

        for (let turn = 0; turn < 50; turn += 1) {
          yield* Effect.yieldNow;
        }

        expect(deploying.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(300_000);
        const verdict = yield* Fiber.join(deploying);

        const pendingNow = WatchHost.use((watches) => watches.pending).pipe(
          Effect.provideContext(host)
        );

        for (let turn = 0; turn < 50 && (yield* pendingNow) > 0; turn += 1) {
          yield* Effect.yieldNow;
        }

        const pending = yield* pendingNow;

        const settled = yield* WatchHost.use((watches) => watches.settle).pipe(
          Effect.provideContext(host)
        );

        yield* Scope.close(scope, Exit.void);

        expect(verdict.rollback?.outcome).toBe("rolled-back");
        expect(verdict.outcome).toBe("failed");
        expect(pending).toBe(0);
        expect(settled).toStrictEqual([]);
        expect(fakes.watches).toStrictEqual([]);
      })
  );
});
