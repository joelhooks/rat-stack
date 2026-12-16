import { watchActor } from "@rat-stack/capability/actor-watch";
import { Approval } from "@rat-stack/capability/approval";
import { gateOutcome } from "@rat-stack/check-harness";
import type { Verdict } from "@rat-stack/check-harness";
import {
  createEffectActor,
  createEffectLogic,
  join,
  setupEffect,
  waitFor,
} from "@xstate/effect";
import { Cause, Deferred, Effect, Option, Ref, Schema } from "effect";
import { types } from "xstate";

import { ApplyReceiptSchema, DeployInputSchema } from "./contracts.js";
import type {
  ApplyReceipt,
  DeployInput,
  DeployStepError,
  DeployVerdict,
  RollbackReceipt,
  WorkerWarning,
} from "./contracts.js";
import { DeployRunner } from "./deploy-runner.js";
import { classifyRows, PlanRowsSchema } from "./plan.js";
import type { PlanRow } from "./plan.js";
import { ProfileNameSchema } from "./profile-name.js";
import { RollbackFailed } from "./rollback-failed.js";
import { RollbackRefused } from "./rollback-refused.js";
import { RollbackRunner } from "./rollback-runner.js";
import { runRollback } from "./rollback.js";
import { decideSource } from "./source.js";
import type { CheckoutState } from "./source.js";
import { WatchHost } from "./watch-host.js";
import { watchReceipt, WatchReceiptSchema } from "./watch-receipt.js";
import type { WatchReceipt } from "./watch-receipt.js";

type StepResult<A> =
  | { readonly kind: "ok"; readonly value: A }
  | {
      readonly kind: "refused";
      readonly keys: readonly string[];
      readonly reason: string;
      readonly resources: readonly string[] | undefined;
      readonly warnings: readonly WorkerWarning[] | undefined;
    }
  | { readonly kind: "crashed" };

const stepResult = <A, R>(
  work: Effect.Effect<A, DeployStepError, R>
): Effect.Effect<StepResult<A>, never, R> =>
  Effect.match(work, {
    onFailure: (failure) =>
      ({
        keys: failure.keys,
        kind: "refused",
        reason: failure.reason,
        resources: failure.resources,
        warnings: failure.warnings,
      }) satisfies StepResult<A>,
    onSuccess: (value): StepResult<A> => ({ kind: "ok", value }),
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.succeed<StepResult<A>>({ kind: "crashed" })
    )
  );

interface DeployContext {
  readonly input: DeployInput;
  readonly plan: readonly PlanRow[];
  readonly verdict: DeployVerdict;
  readonly watch?: WatchReceipt;
  readonly watchCheck?: Verdict;
}

type SourceResult =
  | { readonly kind: "skipped" }
  | { readonly kind: "match"; readonly checkout: CheckoutState }
  | {
      readonly kind: "refused";
      readonly checkout?: CheckoutState;
      readonly keys: readonly string[];
      readonly reason: string;
    }
  | { readonly kind: "crashed" };

const source = createEffectLogic({
  effect: ({ input }) => {
    const expected = input.expectSha;

    if (expected === undefined) {
      return Effect.succeed<SourceResult>(
        input.redeployRolledBack === true
          ? {
              keys: ["expectSha"],
              kind: "refused",
              reason: "redeploy-requires-expect-sha",
            }
          : { kind: "skipped" }
      );
    }

    return stepResult(DeployRunner.use((runner) => runner.source())).pipe(
      Effect.map((result): SourceResult => {
        if (result.kind !== "ok") {
          return result;
        }

        const decision = decideSource(expected, result.value);

        return decision.kind === "match"
          ? { checkout: result.value, kind: "match" }
          : {
              checkout: result.value,
              keys: ["expectSha"],
              kind: "refused",
              reason: decision.reason,
            };
      })
    );
  },
  schemas: {
    input: Schema.Struct({
      expectSha: DeployInputSchema.fields.expectSha,
      redeployRolledBack: DeployInputSchema.fields.redeployRolledBack,
    }),
  },
});

const preflight = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.preflight(input))),
  schemas: { input: DeployInputSchema },
});

const plan = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.plan(input))),
  schemas: { input: DeployInputSchema },
});

const classify = createEffectLogic({
  effect: ({ input }) =>
    Effect.sync(() =>
      classifyRows(input.plan, input.allow, input.ownerApproved)
    ),
  schemas: {
    input: Schema.Struct({
      allow: DeployInputSchema.fields.allow,
      ownerApproved: DeployInputSchema.fields.ownerApproved,
      plan: PlanRowsSchema,
    }),
  },
});

const apply = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.apply(input))),
  schemas: { input: DeployInputSchema },
});

const checks = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.checks(input))),
  schemas: { input: ApplyReceiptSchema },
});

const watch = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.watch(input))),
  schemas: { input: ApplyReceiptSchema },
});

type RollbackStep =
  | { readonly kind: "restored"; readonly receipt: RollbackReceipt }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly receipt?: RollbackReceipt;
      readonly recorded?: false;
    };

const sameVersions = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined
) => {
  const leftRows = Object.entries(left ?? {});

  return (
    leftRows.length === Object.keys(right ?? {}).length &&
    leftRows.every(([worker, version]) => right?.[worker] === version)
  );
};

export const isThisApply = (loaded: ApplyReceipt, applied: ApplyReceipt) =>
  applied.appliedAt !== undefined &&
  loaded.appliedAt === applied.appliedAt &&
  loaded.outcome === applied.outcome &&
  loaded.contentGeneration === applied.contentGeneration &&
  loaded.previousContentGeneration === applied.previousContentGeneration &&
  sameVersions(loaded.previousVersions, applied.previousVersions);

const boundToApply = (applied: ApplyReceipt | undefined) =>
  Effect.provideServiceEffect(
    RollbackRunner,
    Effect.gen(function* bindReceipt() {
      const runner = yield* RollbackRunner;

      return RollbackRunner.of({
        ...runner,
        load: Effect.fn("RollbackRunner.load")((request) =>
          runner.load(request).pipe(
            Effect.filterOrFail(
              (loaded) =>
                applied !== undefined && isThisApply(loaded.receipt, applied),
              () =>
                new RollbackRefused({
                  reason: "recovery-receipt-not-this-apply",
                })
            )
          )
        ),
      });
    })
  );

const rollback = createEffectLogic({
  effect: ({ input }) =>
    Approval.use((approval) =>
      approval.approve("deployRollback", {
        profile: input.profile,
        trigger: input.trigger,
      })
    ).pipe(
      Effect.andThen(
        runRollback({ profile: input.profile }).pipe(
          boundToApply(input.applied)
        )
      ),
      Effect.match({
        onFailure: (failure): RollbackStep => {
          if (Schema.is(RollbackFailed)(failure)) {
            const failed = {
              kind: "failed" as const,
              reason:
                failure.receipt.failure?.reason ??
                `rollback-${failure.receipt.outcome}`,
              receipt: failure.receipt,
            };

            return failure.recorded === false
              ? { ...failed, recorded: false }
              : failed;
          }

          return {
            kind: "failed",
            reason: Schema.is(RollbackRefused)(failure)
              ? failure.reason
              : "rollback-approval-denied",
          };
        },
        onSuccess: (receipt): RollbackStep => ({ kind: "restored", receipt }),
      }),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.succeed<RollbackStep>({
              kind: "failed",
              reason: "rollback-crashed",
            })
      )
    ),
  schemas: {
    input: Schema.Struct({
      applied: Schema.UndefinedOr(ApplyReceiptSchema),
      profile: ProfileNameSchema,
      trigger: Schema.Literals(["post-deploy-checks", "post-deploy-watch"]),
    }),
  },
});

const recordWatch = createEffectLogic({
  effect: ({ input }) =>
    stepResult(DeployRunner.use((runner) => runner.recordWatch(input))),
  schemas: { input: WatchReceiptSchema },
});

const ended = (
  context: DeployContext,
  outcome: DeployVerdict["outcome"],
  step: string,
  keys = context.verdict.keys,
  reason = `${step}-${outcome}`
) => ({
  verdict: { ...context.verdict, keys, outcome, reason, step },
});

const withApplyReceipt = (
  verdict: DeployVerdict,
  receipt: ApplyReceipt
): DeployVerdict => {
  const withWarnings =
    receipt.warnings === undefined
      ? verdict
      : {
          ...verdict,
          warnings: [...(verdict.warnings ?? []), ...receipt.warnings].filter(
            (warning, index, all) =>
              all.findIndex(
                (other) =>
                  other.reason === warning.reason &&
                  other.resource === warning.resource &&
                  other.worker === warning.worker
              ) === index
          ),
        };

  return receipt.providerErrors === undefined
    ? { ...withWarnings, receipt }
    : { ...withWarnings, providerErrors: receipt.providerErrors, receipt };
};

const rollbackPointGap = (receipt: ApplyReceipt | undefined) => {
  const prior = Object.entries(receipt?.previousVersions ?? {});

  if (receipt?.profile === undefined || prior.length === 0) {
    return "apply-receipt-has-no-prior-versions";
  }

  return prior.some(([worker, version]) => receipt.versions[worker] !== version)
    ? undefined
    : "no-worker-version-changed";
};

const checksOutcome = (
  values: readonly Verdict[]
): DeployVerdict["outcome"] => {
  if (
    values.length > 0 &&
    values.every((verdict) => gateOutcome(verdict) === "pass")
  ) {
    return "healthy";
  }

  return values.some((verdict) => gateOutcome(verdict) === "fail")
    ? "failed"
    : "unknown";
};

export const deployMachine = setupEffect({
  actors: {
    apply,
    checks,
    classify,
    plan,
    preflight,
    recordWatch,
    rollback,
    source,
    watch,
  },
  schemas: { context: types<DeployContext>(), input: DeployInputSchema },
}).createMachine({
  context: ({ input }) => ({
    input,
    plan: [],
    verdict: {
      checks: [],
      keys: [],
      outcome: "unknown",
      rows: [],
      step: "source",
    },
  }),
  initial: "source",
  output: ({ context }) => context.verdict,
  states: {
    apply: {
      invoke: {
        input: ({ context }) => context.input,
        onDone: ({ context, event }) => {
          if (event.output.kind === "crashed") {
            return {
              context: ended(context, "crashed", "apply"),
              target: "applyCrashed",
            };
          }

          if (event.output.kind === "refused") {
            return {
              context: ended(
                context,
                "failed",
                "apply",
                event.output.keys,
                event.output.reason
              ),
              target: "failed",
            };
          }

          if (event.output.value.outcome !== "applied") {
            const { failure } = event.output.value;

            const unsuccessful: DeployVerdict = {
              ...withApplyReceipt(context.verdict, event.output.value),
              outcome:
                event.output.value.outcome === "prepared"
                  ? "unknown"
                  : event.output.value.outcome,
              step: "apply",
            };

            return {
              context: {
                verdict:
                  failure === undefined
                    ? unsuccessful
                    : {
                        ...unsuccessful,
                        keys: failure.keys,
                        reason: failure.reason,
                      },
              },
              target: "applyUnsuccessful",
            };
          }

          return {
            context: {
              verdict: withApplyReceipt(context.verdict, event.output.value),
            },
            target: "checks",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "apply"),
          target: "applyCrashed",
        },
        src: "apply",
      },
    },
    applyCrashed: { type: "final" },
    applyUnsuccessful: { type: "final" },
    checks: {
      invoke: {
        input: ({ context }) =>
          context.verdict.receipt ?? {
            notUpdated: [],
            outcome: "crashed",
            retainedOrphans: [],
            updated: [],
            versions: {},
          },
        onDone: ({ context, event }) => {
          if (event.output.kind === "crashed") {
            return {
              context: ended(context, "crashed", "checks"),
              target: "checksCrashed",
            };
          }

          if (event.output.kind === "refused") {
            return {
              context: ended(
                context,
                "failed",
                "checks",
                event.output.keys,
                event.output.reason
              ),
              target: "failed",
            };
          }

          const outcome = checksOutcome(event.output.value);

          const checked: DeployVerdict = {
            ...context.verdict,
            checks: event.output.value,
            outcome,
            step: "checks",
          };

          if (outcome === "healthy") {
            return { context: { verdict: checked }, target: "watching" };
          }

          if (outcome !== "failed") {
            return {
              context: {
                verdict: {
                  ...checked,
                  reason: "post-deploy-checks-held",
                  rollback: {
                    outcome: "not-attempted",
                    reason: "checks-unknown-hold",
                  },
                },
              },
              target: "verdict",
            };
          }

          const gap = rollbackPointGap(context.verdict.receipt);

          if (gap === undefined) {
            return {
              context: { verdict: checked },
              target: "rollingBackChecks",
            };
          }

          return {
            context: {
              verdict: {
                ...checked,
                reason: "post-deploy-checks-no-rollback-point",
                rollback: { outcome: "not-attempted", reason: gap },
              },
            },
            target: "verdict",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "checks"),
          target: "checksCrashed",
        },
        src: "checks",
      },
    },
    checksCrashed: { type: "final" },
    checksRollbackFailed: { type: "final" },
    checksRolledBack: { type: "final" },
    classify: {
      invoke: {
        input: ({ context }) => ({
          allow: context.input.allow,
          ownerApproved: context.input.ownerApproved ?? false,
          plan: context.plan,
        }),
        onDone: ({ context, event }) => {
          if (event.output.outcome !== "pass") {
            const { verdict } = ended(
              context,
              event.output.outcome === "unknown" ? "unknown" : "refused",
              "classify",
              context.verdict.keys,
              event.output.error.reason
            );

            return {
              context: {
                verdict: {
                  ...verdict,
                  resources: event.output.error.resources,
                },
              },
              target: "refused",
            };
          }

          if (context.input.mode === "plan") {
            return {
              context: {
                verdict: {
                  ...context.verdict,
                  outcome: "planned",
                  rows: event.output.rows,
                  step: "classify",
                },
              },
              target: "planned",
            };
          }

          return {
            context: {
              verdict: { ...context.verdict, rows: event.output.rows },
            },
            target: "apply",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "classify"),
          target: "classifyCrashed",
        },
        src: "classify",
      },
    },
    classifyCrashed: { type: "final" },
    failed: { type: "final" },
    plan: {
      invoke: {
        input: ({ context }) => context.input,
        onDone: ({ context, event }) => {
          if (event.output.kind === "crashed") {
            return {
              context: ended(context, "crashed", "plan"),
              target: "planCrashed",
            };
          }

          if (event.output.kind === "refused") {
            const { verdict } = ended(
              context,
              "refused",
              "plan",
              event.output.keys,
              event.output.reason
            );

            const withResources =
              event.output.resources === undefined
                ? verdict
                : { ...verdict, resources: event.output.resources };

            return {
              context: {
                verdict:
                  event.output.warnings === undefined
                    ? withResources
                    : { ...withResources, warnings: event.output.warnings },
              },
              target: "refused",
            };
          }

          const drift = event.output.value.drift ?? [];
          const driftResources = drift.map((target) => target.resource);
          const warnings = event.output.value.warnings ?? [];

          if (drift.length > 0 && context.input.redeployRolledBack !== true) {
            const { verdict } = ended(
              context,
              "refused",
              "plan",
              drift.map((target) => target.worker),
              "worker-live-version-differs-from-state"
            );

            return {
              context: {
                verdict: {
                  ...verdict,
                  resources: driftResources,
                  rows: event.output.value.rows,
                  warnings,
                },
              },
              target: "refused",
            };
          }

          const planned = {
            ...context.verdict,
            receipt: event.output.value.receipt,
            rows: event.output.value.rows,
            warnings,
          };

          return {
            context: {
              plan: event.output.value.rows,
              verdict:
                drift.length === 0
                  ? planned
                  : { ...planned, resources: driftResources },
            },
            target: "classify",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "plan"),
          target: "planCrashed",
        },
        src: "plan",
      },
    },
    planCrashed: { type: "final" },
    planned: { type: "final" },
    preflight: {
      invoke: {
        input: ({ context }) => context.input,
        onDone: ({ context, event }) => {
          if (event.output.kind === "crashed") {
            return {
              context: ended(context, "crashed", "preflight"),
              target: "preflightCrashed",
            };
          }

          if (event.output.kind === "refused") {
            return {
              context: ended(
                context,
                "refused",
                "preflight",
                event.output.keys,
                event.output.reason
              ),
              target: "refused",
            };
          }

          return {
            context: {
              verdict: { ...context.verdict, keys: event.output.value },
            },
            target: "plan",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "preflight"),
          target: "preflightCrashed",
        },
        src: "preflight",
      },
    },
    preflightCrashed: { type: "final" },
    recordingWatch: {
      invoke: {
        input: ({ context }) =>
          context.watch ?? watchReceipt(context.input.profile, "crashed"),
        onDone: { target: "watched" },
        onError: { target: "watched" },
        src: "recordWatch",
      },
    },
    refused: { type: "final" },
    rollingBack: {
      invoke: {
        input: ({ context }) => ({
          applied: context.verdict.receipt,
          profile: context.input.profile,
          trigger: "post-deploy-watch" as const,
        }),
        onDone: ({ context, event }) => {
          const details =
            context.watchCheck === undefined
              ? {}
              : { check: context.watchCheck };

          if (event.output.kind === "restored") {
            return {
              context: {
                watch: watchReceipt(context.input.profile, "rolled-back", {
                  ...details,
                  rollback: event.output.receipt,
                }),
              },
              target: "recordingWatch",
            };
          }

          const attempted = {
            ...details,
            rollbackReason: event.output.reason,
          };

          const failed =
            event.output.recorded === false
              ? { ...attempted, rollbackRecorded: false as const }
              : attempted;

          return {
            context: {
              watch: watchReceipt(
                context.input.profile,
                "rollback-failed",
                event.output.receipt === undefined
                  ? failed
                  : { ...failed, rollback: event.output.receipt }
              ),
            },
            target: "recordingWatch",
          };
        },
        onError: {
          context: ({ context }) => ({
            watch: watchReceipt(context.input.profile, "rollback-failed", {
              rollbackReason: "rollback-crashed",
            }),
          }),
          target: "recordingWatch",
        },
        src: "rollback",
      },
    },
    rollingBackChecks: {
      invoke: {
        input: ({ context }) => ({
          applied: context.verdict.receipt,
          profile: context.input.profile,
          trigger: "post-deploy-checks" as const,
        }),
        onDone: ({ context, event }) => {
          if (event.output.kind === "restored") {
            return {
              context: {
                verdict: {
                  ...context.verdict,
                  reason: "post-deploy-checks-rolled-back",
                  rollback: {
                    outcome: "rolled-back",
                    receipt: event.output.receipt,
                  },
                },
              },
              target: "checksRolledBack",
            };
          }

          const failed = {
            outcome: "rollback-failed" as const,
            reason: event.output.reason,
          };

          const withReceipt =
            event.output.receipt === undefined
              ? failed
              : { ...failed, receipt: event.output.receipt };

          return {
            context: {
              verdict: {
                ...context.verdict,
                reason: "post-deploy-checks-rollback-failed",
                rollback:
                  event.output.recorded === false
                    ? { ...withReceipt, receiptRecorded: false }
                    : withReceipt,
              },
            },
            target: "checksRollbackFailed",
          };
        },
        onError: {
          context: ({ context }) => ({
            verdict: {
              ...context.verdict,
              reason: "post-deploy-checks-rollback-failed",
              rollback: {
                outcome: "rollback-failed",
                reason: "rollback-crashed",
              },
            },
          }),
          target: "checksRollbackFailed",
        },
        src: "rollback",
      },
    },
    source: {
      invoke: {
        input: ({ context }) => context.input,
        onDone: ({ context, event }) => {
          if (event.output.kind === "crashed") {
            return {
              context: ended(context, "crashed", "source"),
              target: "sourceCrashed",
            };
          }

          if (event.output.kind === "refused") {
            const { verdict } = ended(
              context,
              "refused",
              "source",
              event.output.keys,
              event.output.reason
            );

            return {
              context: {
                verdict:
                  event.output.checkout === undefined
                    ? verdict
                    : { ...verdict, checkout: event.output.checkout },
              },
              target: "refused",
            };
          }

          return {
            context: {
              verdict:
                event.output.kind === "match"
                  ? { ...context.verdict, checkout: event.output.checkout }
                  : context.verdict,
            },
            target: "preflight",
          };
        },
        onError: {
          context: ({ context }) => ended(context, "crashed", "source"),
          target: "sourceCrashed",
        },
        src: "source",
      },
    },
    sourceCrashed: { type: "final" },
    verdict: { type: "final" },
    watched: { type: "final" },
    watching: {
      invoke: {
        input: ({ context }) =>
          context.verdict.receipt ?? {
            notUpdated: [],
            outcome: "crashed",
            retainedOrphans: [],
            updated: [],
            versions: {},
          },
        onDone: ({ context, event }) => {
          if (event.output.kind !== "ok") {
            return {
              context: {
                watch: watchReceipt(context.input.profile, "crashed"),
              },
              target: "recordingWatch",
            };
          }

          const observed = gateOutcome(event.output.value);

          if (observed === "pass") {
            return {
              context: {
                watch: watchReceipt(context.input.profile, "passed", {
                  check: event.output.value,
                }),
              },
              target: "recordingWatch",
            };
          }

          if (observed === "fail") {
            return {
              context: { watchCheck: event.output.value },
              target: "rollingBack",
            };
          }

          return {
            context: {
              watch: watchReceipt(
                context.input.profile,
                event.output.value.outcome === "not-settled"
                  ? "held"
                  : "crashed",
                {
                  check: event.output.value,
                }
              ),
            },
            target: "recordingWatch",
          };
        },
        onError: {
          context: ({ context }) => ({
            watch: watchReceipt(context.input.profile, "crashed"),
          }),
          target: "recordingWatch",
        },
        src: "watch",
      },
    },
  },
});

interface LifecycleView {
  readonly done: boolean;
  readonly watch: WatchReceipt | undefined;
  readonly watchCheck: Verdict | undefined;
}

const interruptedWatch = (
  view: Option.Option<LifecycleView>,
  profile: string
): Option.Option<WatchReceipt> => {
  if (Option.isNone(view)) {
    return Option.some(watchReceipt(profile, "interrupted"));
  }

  if (view.value.done) {
    return Option.none();
  }

  if (view.value.watch === undefined && view.value.watchCheck !== undefined) {
    return Option.some(
      watchReceipt(profile, "rollback-failed", {
        check: view.value.watchCheck,
        rollbackReason: "rollback-interrupted",
      })
    );
  }

  return Option.some(view.value.watch ?? watchReceipt(profile, "interrupted"));
};

const deployLifecycle = (
  input: DeployInput,
  reported: Deferred.Deferred<DeployVerdict>,
  seen: Ref.Ref<Option.Option<() => LifecycleView>>
) =>
  Effect.gen(function* runLifecycle() {
    const actor = yield* createEffectActor(deployMachine, { input });
    yield* watchActor("deployMachine", actor);

    yield* Ref.set(
      seen,
      Option.some(() => {
        const snapshot = actor.getSnapshot();

        return {
          done: snapshot.status === "done",
          watch: snapshot.context.watch,
          watchCheck: snapshot.context.watchCheck,
        };
      })
    );

    const verdict = yield* waitFor(
      actor,
      (snapshot) =>
        snapshot.status !== "active" ||
        snapshot.matches("watching") ||
        snapshot.matches("rollingBack") ||
        snapshot.matches("recordingWatch")
    ).pipe(Effect.orDie);

    yield* Deferred.succeed(reported, verdict.context.verdict);

    // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- Step crashes are explicit states; an unexpected machine failure remains a defect.
    yield* join(actor).pipe(Effect.orDie);

    return Option.fromUndefinedOr(actor.getSnapshot().context.watch);
  }).pipe(
    Effect.scoped,
    Effect.onInterrupt(() =>
      Effect.gen(function* recordInterruptedWatch() {
        if (!(yield* Deferred.isDone(reported))) {
          yield* Deferred.interrupt(reported);

          return;
        }

        const view = (yield* Ref.get(seen)).pipe(Option.map((read) => read()));

        yield* Option.match(interruptedWatch(view, input.profile), {
          onNone: () => Effect.void,
          onSome: (receipt) =>
            DeployRunner.use((runner) => runner.recordWatch(receipt)).pipe(
              Effect.ignore
            ),
        });
      })
    ),
    Effect.catchCause((cause) =>
      Effect.gen(function* settleCrashedLifecycle() {
        if (Cause.hasInterrupts(cause)) {
          return yield* Effect.failCause(cause);
        }

        if (!(yield* Deferred.isDone(reported))) {
          yield* Deferred.failCause(reported, cause);

          return Option.none<WatchReceipt>();
        }

        const crashed = watchReceipt(input.profile, "crashed");

        yield* DeployRunner.use((runner) => runner.recordWatch(crashed)).pipe(
          Effect.ignore
        );

        return Option.some(crashed);
      })
    )
  );

export const runDeploy = Effect.fn("runDeploy")(function* runDeploy(
  input: DeployInput
) {
  const host = yield* WatchHost;
  const reported = yield* Deferred.make<DeployVerdict>();
  const seen = yield* Ref.make(Option.none<() => LifecycleView>());

  yield* host.hold(deployLifecycle(input, reported, seen));

  return yield* Deferred.await(reported);
});
