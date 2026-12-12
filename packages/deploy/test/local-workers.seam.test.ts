import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Ref, Schema } from "effect";

import { summarizeApply } from "../src/apply-receipt.js";
import { DeployStepError } from "../src/contracts.js";
import type {
  ApplyReceipt,
  WorkerDrift,
  WorkerWarning,
} from "../src/contracts.js";
import { driverRedeployMessage } from "../src/deployment-session.js";
import {
  captureRollbackPoint,
  planWorkers,
  preserveApplyEvidence,
} from "../src/local.js";
import type { PersistedWorker, WorkerRow } from "../src/local.js";
import { redeployStateVersions } from "../src/worker-drift.js";
import { readWorkerVersionSet } from "../src/worker-version-readback.js";
import { runOnActorClock } from "./actor-clock.js";
import {
  CloudflareFake,
  pageSize,
  serving,
  sessionOver,
  wireTime,
} from "./fixtures/cloudflare-fake.js";

const website = {
  fqn: "RatStack/prod/Website",
  worker: "ratstack-prod-website",
} as const;

const mischief = {
  fqn: "RatStack/prod/Mischief",
  worker: "ratstack-prod-mischief",
} as const;

const quickPoll = { deadlineMs: 0, initialDelayMs: 1, maximumDelayMs: 1 };

const reader = (state: ReadonlyMap<string, PersistedWorker>) => (fqn: string) =>
  Effect.succeed(state.get(fqn));

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(
        Option.filter(
          Cause.findErrorOption(exit.cause),
          Schema.is(DeployStepError)
        )
      )
    : undefined;

const LiveDeployment = Schema.Literals([
  "single",
  "split",
  "below-full",
  "empty",
  "unavailable",
]);

describe("deploymentSession", () => {
  it("the fake's paired timestamps share a second, so a string sort would order them wrongly", () => {
    expect(wireTime(2).slice(0, 19)).toBe(wireTime(3).slice(0, 19));
    expect(wireTime(3).localeCompare(wireTime(2))).toBeLessThan(0);
  });

  it.effect.prop(
    "reads the newest deployment by parsed time from one oldest-first, mixed-precision page",
    {
      situation: LiveDeployment,
      uploads: Schema.Int.check(Schema.isBetween({ maximum: 14, minimum: 1 })),
    },
    ({ situation, uploads }) =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();

        for (let index = 1; index <= uploads; index += 1) {
          cloudflare.upload(website.worker, `website-v${index}`);
        }

        if (situation === "split") {
          cloudflare.deploy(website.worker, [
            { percentage: 50, version_id: "website-v1" },
            { percentage: 50, version_id: `website-v${uploads}` },
          ]);
        } else if (situation === "below-full") {
          cloudflare.deploy(website.worker, [
            { percentage: 90, version_id: `website-v${uploads}` },
          ]);
        } else if (situation === "empty") {
          cloudflare.deployments.set(website.worker, []);
        } else if (situation === "unavailable") {
          cloudflare.failReads.add(website.worker);
        }

        const session = yield* cloudflare.session(driverRedeployMessage);
        const current = yield* Effect.exit(session.current(website.worker));

        if (situation === "unavailable") {
          expect(failureOf(current)?.reason).toBe(
            "worker-deployment-read-refused"
          );
          expect(failureOf(current)?.keys).toStrictEqual([website.worker]);

          return;
        }

        expect(current).toStrictEqual(
          Exit.succeed(
            situation === "single"
              ? Option.some(`website-v${uploads}`)
              : Option.none()
          )
        );

        const history = yield* session.history(website.worker);
        const times = history.map((deployment) => deployment.createdAtMicros);

        expect(history.length).toBeLessThanOrEqual(pageSize);
        expect(times).toStrictEqual(
          times.toSorted((left, right) => right - left)
        );
      }),
    { arbitrary: { runs: 80 } }
  );

  it.effect(
    "an unparseable created_on is a refused read, not an old deployment",
    () =>
      Effect.gen(function* test() {
        const session = yield* sessionOver(
          serving({
            errors: [],
            result: {
              deployments: [
                {
                  annotations: {},
                  created_on: "yesterday",
                  id: "fixture",
                  source: "api",
                  strategy: "percentage",
                  versions: [{ percentage: 100, version_id: "website-v1" }],
                },
              ],
            },
            success: true,
          }),
          driverRedeployMessage
        );

        const outcome = yield* Effect.exit(session.current(website.worker));

        expect(failureOf(outcome)?.reason).toBe(
          "worker-deployment-read-refused"
        );
      })
  );

  it.live("a read that never answers times out as a refused read", () =>
    Effect.gen(function* test() {
      const cloudflare = new CloudflareFake();
      cloudflare.upload(website.worker, "website-v1");
      cloudflare.stallReads.add(website.worker);

      const session = yield* cloudflare.session(driverRedeployMessage, 20);
      const outcome = yield* Effect.exit(session.current(website.worker));

      expect(failureOf(outcome)?.reason).toBe("worker-deployment-read-refused");
    })
  );

  it.effect(
    "a restore names only a version uploaded to that script and records the driver's message",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        cloudflare.upload(website.worker, "website-v1");
        cloudflare.upload(website.worker, "website-v2");
        cloudflare.upload(mischief.worker, "mischief-v1");

        const session = yield* cloudflare.session(driverRedeployMessage);

        const crossed = yield* Effect.exit(
          session.restore(website.worker, "mischief-v1")
        );

        expect(failureOf(crossed)?.reason).toBe("worker-rollback-refused");
        expect(cloudflare.writes).toStrictEqual([]);

        yield* session.restore(website.worker, "website-v1");

        const [newest] = yield* session.history(website.worker);

        expect(newest?.message).toBe(driverRedeployMessage);
        expect(cloudflare.writes).toStrictEqual([
          { script: website.worker, version: "website-v1" },
        ]);
      })
  );
});

const Situation = Schema.Literals([
  "in-sync",
  "driver-rollback",
  "paged-driver-rollback",
  "manual-rollback",
  "hotfix",
  "hand-reverted-hotfix",
  "paged-hotfix-rollback",
  "split",
  "empty",
  "unavailable",
]);

type SituationValue = typeof Situation.Type;

const arrange = (cloudflare: CloudflareFake, situation: SituationValue) => {
  if (situation === "empty") {
    cloudflare.deployments.set(website.worker, []);

    return;
  }

  cloudflare.upload(website.worker, "website-v1");
  cloudflare.upload(website.worker, "website-v2");

  if (situation === "driver-rollback") {
    cloudflare.driverRollback(website.worker, "website-v1");
  } else if (situation === "paged-driver-rollback") {
    for (let step = 0; step < pageSize; step += 1) {
      cloudflare.deploy(website.worker, [
        { percentage: 100, version_id: "website-v2" },
      ]);
    }

    cloudflare.driverRollback(website.worker, "website-v1");
  } else if (situation === "manual-rollback") {
    cloudflare.manualRollback(website.worker, "website-v1");
  } else if (situation === "hotfix") {
    cloudflare.upload(website.worker, "website-hotfix");
  } else if (situation === "hand-reverted-hotfix") {
    cloudflare.upload(website.worker, "website-hotfix");
    cloudflare.manualRollback(website.worker, "website-v2");
  } else if (situation === "paged-hotfix-rollback") {
    for (let step = 1; step <= pageSize + 1; step += 1) {
      cloudflare.upload(website.worker, `website-hotfix-${step}`);
    }

    cloudflare.manualRollback(website.worker, `website-hotfix-${pageSize}`);
  } else if (situation === "split") {
    cloudflare.deploy(website.worker, [
      { percentage: 50, version_id: "website-v1" },
      { percentage: 50, version_id: "website-v2" },
    ]);
  } else if (situation === "unavailable") {
    cloudflare.failReads.add(website.worker);
  }
};

const lastApply: ApplyReceipt = {
  notUpdated: [],
  outcome: "applied",
  previousVersions: {
    [mischief.worker]: "mischief-v1",
    [website.worker]: "website-v1",
  },
  profile: "fixture",
  retainedOrphans: [],
  updated: [website.fqn],
  versions: {
    [mischief.worker]: "mischief-v1",
    [website.worker]: "website-v2",
  },
};

type Expected =
  | { readonly kind: "refused"; readonly reason: string }
  | {
      readonly drift: readonly WorkerDrift[];
      readonly kind: "planned";
      readonly warnings: readonly WorkerWarning[];
    };

const planned = (
  drift: readonly WorkerDrift[] = [],
  warnings: readonly WorkerWarning[] = []
): Expected => ({ drift, kind: "planned", warnings });

const warned = (reason: WorkerWarning["reason"]) =>
  planned([], [{ reason, resource: website.fqn, worker: website.worker }]);

const refused = (reason: string): Expected => ({ kind: "refused", reason });

interface PlanCase {
  readonly action: "noop" | "update";
  readonly receipt: boolean;
  readonly recorded: boolean;
  readonly redeploy: boolean;
  readonly situation: SituationValue;
}

const expectedPlan = ({
  action,
  receipt,
  recorded,
  redeploy,
  situation,
}: PlanCase): Expected => {
  if (situation === "unavailable") {
    return action === "update" || redeploy
      ? refused("worker-live-version-read-refused")
      : warned("worker-live-version-unread");
  }

  if (situation === "split" || (situation === "empty" && action === "update")) {
    return refused("previous-live-version-not-single-deployment");
  }

  if (situation === "empty") {
    return warned("worker-has-no-deployment");
  }

  if (action === "update") {
    return planned();
  }

  if (!recorded && !receipt) {
    return warned("worker-expected-version-unknown");
  }

  if (situation === "in-sync" || situation === "hand-reverted-hotfix") {
    return planned();
  }

  if (situation === "hotfix") {
    return refused("worker-live-version-out-of-band");
  }

  if (
    receipt &&
    (situation === "driver-rollback" || situation === "paged-driver-rollback")
  ) {
    return planned([
      {
        liveVersion: "website-v1",
        resource: website.fqn,
        stateVersion: "website-v2",
        worker: website.worker,
      },
    ]);
  }

  return warned("worker-drift-unproven");
};

describe("planWorkers", () => {
  it.effect.prop(
    "counts a Worker as rolled back only on the driver's own proof, refuses visible hotfixes, and warns on the rest",
    {
      action: Schema.Literals(["noop", "update"]),
      receipt: Schema.Boolean,
      recorded: Schema.Boolean,
      redeploy: Schema.Boolean,
      situation: Situation,
    },
    (planCase) =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        arrange(cloudflare, planCase.situation);
        cloudflare.upload(mischief.worker, "mischief-v1");

        const state = new Map<string, PersistedWorker>([
          [
            website.fqn,
            {
              versionId: planCase.recorded ? "website-v2" : undefined,
              workerName: website.worker,
            },
          ],
          [
            mischief.fqn,
            { versionId: "mischief-v1", workerName: mischief.worker },
          ],
        ]);

        const rows: readonly WorkerRow[] = [
          { action: planCase.action, fqn: website.fqn },
          { action: "noop", fqn: mischief.fqn },
          { action: "create", fqn: "RatStack/prod/Unborn" },
        ];

        const session = yield* cloudflare.session(driverRedeployMessage);

        const outcome = yield* Effect.exit(
          planWorkers(
            rows,
            reader(state),
            session,
            planCase.redeploy,
            planCase.receipt ? lastApply : undefined
          )
        );

        const expected = expectedPlan(planCase);

        if (expected.kind === "refused") {
          expect(failureOf(outcome)?.reason).toBe(expected.reason);
          expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);
          expect(failureOf(outcome)?.resources).toStrictEqual([website.fqn]);

          return;
        }

        expect(outcome).toStrictEqual(
          Exit.succeed({ drift: expected.drift, warnings: expected.warnings })
        );
      }),
    { arbitrary: { runs: 400 } }
  );

  it.effect(
    "a hotfix refusal outranks a split and an unread Worker, and keeps the plan's warnings",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        arrange(cloudflare, "hotfix");
        cloudflare.upload(mischief.worker, "mischief-v1");
        cloudflare.upload(mischief.worker, "mischief-v2");
        cloudflare.deploy(mischief.worker, [
          { percentage: 50, version_id: "mischief-v1" },
          { percentage: 50, version_id: "mischief-v2" },
        ]);
        cloudflare.failReads.add("ratstack-prod-workshop");
        cloudflare.failReads.add("ratstack-prod-memes");

        const state = new Map<string, PersistedWorker>([
          [
            website.fqn,
            { versionId: "website-v2", workerName: website.worker },
          ],
          [
            mischief.fqn,
            { versionId: "mischief-v2", workerName: mischief.worker },
          ],
          [
            "RatStack/prod/Workshop",
            { versionId: "workshop-v1", workerName: "ratstack-prod-workshop" },
          ],
          [
            "RatStack/prod/Memes",
            { versionId: "memes-v1", workerName: "ratstack-prod-memes" },
          ],
        ]);

        const session = yield* cloudflare.session(driverRedeployMessage);

        const outcome = yield* Effect.exit(
          planWorkers(
            [
              { action: "noop", fqn: website.fqn },
              { action: "noop", fqn: mischief.fqn },
              { action: "update", fqn: "RatStack/prod/Workshop" },
              { action: "noop", fqn: "RatStack/prod/Memes" },
            ],
            reader(state),
            session,
            false
          )
        );

        expect(failureOf(outcome)?.reason).toBe(
          "worker-live-version-out-of-band"
        );
        expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);
        expect(failureOf(outcome)?.warnings).toStrictEqual([
          {
            reason: "worker-live-version-unread",
            resource: "RatStack/prod/Memes",
            worker: "ratstack-prod-memes",
          },
        ]);
      })
  );

  it.effect("an unreadable state row refuses the plan", () =>
    Effect.gen(function* test() {
      const cloudflare = new CloudflareFake();
      cloudflare.upload(website.worker, "website-v1");
      const session = yield* cloudflare.session(driverRedeployMessage);

      const outcome = yield* Effect.exit(
        planWorkers(
          [{ action: "noop", fqn: website.fqn }],
          (fqn) =>
            new DeployStepError({
              keys: [fqn],
              reason: "worker-state-read-refused",
              step: "plan",
            }),
          session,
          false
        )
      );

      expect(failureOf(outcome)?.reason).toBe("worker-state-read-refused");
    })
  );
});

describe("captureRollbackPoint", () => {
  it.effect.prop(
    "records live versions by script name, fails closed only for Workers this apply mutates, and warns on the rest",
    {
      action: Schema.Literals(["noop", "update"]),
      redeploying: Schema.Boolean,
      situation: Schema.Literals(["single", "split", "unavailable"]),
    },
    ({ action, redeploying, situation }) =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        cloudflare.upload(website.worker, "website-v1");
        cloudflare.upload(mischief.worker, "mischief-v1");

        if (situation === "split") {
          cloudflare.deploy(website.worker, [
            { percentage: 50, version_id: "website-v1" },
            { percentage: 50, version_id: "website-v0" },
          ]);
        } else if (situation === "unavailable") {
          cloudflare.failReads.add(website.worker);
        }

        const state = new Map<string, PersistedWorker>([
          [website.fqn, { versionId: undefined, workerName: website.worker }],
          [mischief.fqn, { versionId: undefined, workerName: mischief.worker }],
        ]);

        const session = yield* cloudflare.session(driverRedeployMessage);

        const outcome = yield* Effect.exit(
          captureRollbackPoint(
            [
              { action, fqn: website.fqn },
              { action: "noop", fqn: mischief.fqn },
            ],
            reader(state),
            session,
            new Set(redeploying ? [website.fqn] : [])
          )
        );

        const mutating = action === "update" || redeploying;

        if (situation === "single") {
          expect(outcome).toStrictEqual(
            Exit.succeed({
              previousVersions: {
                [mischief.worker]: "mischief-v1",
                [website.worker]: "website-v1",
              },
              steadyVersions: mutating
                ? { [mischief.worker]: "mischief-v1" }
                : {
                    [mischief.worker]: "mischief-v1",
                    [website.worker]: "website-v1",
                  },
              warnings: [],
            })
          );
        } else if (mutating) {
          expect(failureOf(outcome)?.reason).toBe(
            situation === "split"
              ? "previous-live-version-not-single-deployment"
              : "previous-live-version-readback-refused"
          );
          expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);
        } else {
          expect(outcome).toStrictEqual(
            Exit.succeed({
              previousVersions: { [mischief.worker]: "mischief-v1" },
              steadyVersions: { [mischief.worker]: "mischief-v1" },
              warnings:
                situation === "unavailable"
                  ? [
                      {
                        reason: "worker-live-version-unread",
                        resource: website.fqn,
                        worker: website.worker,
                      },
                    ]
                  : [],
            })
          );
        }
      })
  );
});

const rolledBack = (
  cloudflare: CloudflareFake,
  script: string,
  prefix: string
) => {
  cloudflare.upload(script, `${prefix}-v1`);
  cloudflare.upload(script, `${prefix}-v2`);
  cloudflare.driverRollback(script, `${prefix}-v1`);
};

const drift: readonly WorkerDrift[] = [
  {
    liveVersion: "website-v1",
    resource: website.fqn,
    stateVersion: "website-v2",
    worker: website.worker,
  },
  {
    liveVersion: "mischief-v1",
    resource: mischief.fqn,
    stateVersion: "mischief-v2",
    worker: mischief.worker,
  },
];

const redeployThenPreserve = Effect.fn("redeployThenPreserve")(
  function* redeployThenPreserve(
    cloudflare: CloudflareFake,
    targets: readonly WorkerDrift[] = drift
  ) {
    const session = yield* cloudflare.session(driverRedeployMessage);
    const completed = yield* Ref.make<readonly string[]>([]);

    return yield* redeployStateVersions(targets, session, {
      ...quickPoll,
      onRestored: (resource) =>
        Ref.update(completed, (rows) => [...rows, resource]),
    }).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.gen(function* preserve() {
          return yield* preserveApplyEvidence(cause, {
            completed: yield* Ref.get(completed),
            contentGeneration: Option.some("generation"),
            pending: targets.map((target) => target.resource),
            previousVersions: {
              [mischief.worker]: "mischief-v1",
              [website.worker]: "website-v1",
            },
            retainedOrphans: [],
            targetVersions: Object.fromEntries(
              targets.map((target) => [target.worker, target.stateVersion])
            ),
          });
        })
      )
    );
  }
);

describe("redeployStateVersions", () => {
  it.effect(
    "a second Worker's refused restore leaves a partial receipt naming the first and the failure",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        rolledBack(cloudflare, website.worker, "website");
        rolledBack(cloudflare, mischief.worker, "mischief");
        cloudflare.failWrites.add(mischief.worker);

        const receipt = yield* redeployThenPreserve(cloudflare);

        expect(receipt).toStrictEqual({
          contentGeneration: "generation",
          failure: {
            keys: [mischief.worker],
            reason: "state-version-redeploy-refused",
          },
          notUpdated: [mischief.fqn],
          outcome: "partial",
          previousVersions: {
            [mischief.worker]: "mischief-v1",
            [website.worker]: "website-v1",
          },
          retainedOrphans: [],
          targetVersions: {
            [mischief.worker]: "mischief-v2",
            [website.worker]: "website-v2",
          },
          updated: [website.fqn],
          versions: {},
        });
        expect(cloudflare.live(website.worker)).toBe("website-v2");
        expect(cloudflare.live(mischief.worker)).toBe("mischief-v1");
      })
  );

  it.effect(
    "a refusal before any write fails with its reason and no receipt",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        rolledBack(cloudflare, website.worker, "website");
        rolledBack(cloudflare, mischief.worker, "mischief");
        cloudflare.failReads.add(website.worker);

        const outcome = yield* Effect.exit(redeployThenPreserve(cloudflare));

        expect(failureOf(outcome)?.reason).toBe(
          "worker-deployment-read-refused"
        );
        expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);
        expect(cloudflare.writes).toStrictEqual([]);
      })
  );

  it.effect(
    "a target that names another script's version is refused without a write",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        rolledBack(cloudflare, website.worker, "website");
        rolledBack(cloudflare, mischief.worker, "mischief");

        const outcome = yield* Effect.exit(
          redeployThenPreserve(cloudflare, [
            {
              liveVersion: "website-v1",
              resource: website.fqn,
              stateVersion: "mischief-v2",
              worker: website.worker,
            },
          ])
        );

        expect(failureOf(outcome)?.reason).toBe(
          "state-version-redeploy-refused"
        );
        expect(cloudflare.writes).toStrictEqual([]);
      })
  );

  it.effect(
    "a Worker already at its state version is confirmed without a write, reads back at once, and the apply is complete",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        cloudflare.upload(website.worker, "website-v1");
        cloudflare.upload(website.worker, "website-v2");
        const session = yield* cloudflare.session(driverRedeployMessage);

        const redeployed = yield* redeployStateVersions(
          drift.slice(0, 1),
          session,
          {
            ...quickPoll,
            onRestored: () => Effect.die("no-write-expected"),
          }
        );

        const readback = yield* readWorkerVersionSet(
          [{ action: "noop", attributes: { workerName: website.worker } }],
          { [website.worker]: "website-v2" },
          session.current,
          quickPoll,
          redeployed.versions
        );

        expect(redeployed).toStrictEqual({
          confirmedWithoutWrite: [website.fqn],
          versions: { [website.worker]: "website-v2" },
        });
        expect(cloudflare.writes).toStrictEqual([]);
        expect(readback.versions).toStrictEqual({
          [website.worker]: "website-v2",
        });
        expect(readback.checks[0]?.counts.attempts).toBe(1);
        expect(
          summarizeApply(
            [website.fqn],
            [],
            "success",
            [],
            redeployed.confirmedWithoutWrite
          ).outcome
        ).toBe("applied");
      })
  );

  it.effect.prop(
    "a restore that settles late is confirmed inside the deadline; one that never settles is unconfirmed",
    {
      hiddenReads: Schema.Int.check(
        Schema.isBetween({ maximum: 8, minimum: 0 })
      ),
    },
    ({ hiddenReads }) =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        rolledBack(cloudflare, website.worker, "website");
        cloudflare.settleAfterReads.set(website.worker, hiddenReads);

        const options = {
          deadlineMs: 4000,
          initialDelayMs: 1000,
          maximumDelayMs: 1000,
        };

        const session = yield* cloudflare.session(driverRedeployMessage);

        const outcome = yield* runOnActorClock(
          Effect.exit(
            redeployStateVersions(drift.slice(0, 1), session, {
              ...options,
              onRestored: () => Effect.void,
            })
          ),
          options.deadlineMs + 1
        );

        if (hiddenReads <= 4) {
          expect(outcome).toStrictEqual(
            Exit.succeed({
              confirmedWithoutWrite: [],
              versions: { [website.worker]: "website-v2" },
            })
          );
        } else {
          expect(failureOf(outcome)?.reason).toBe(
            "state-version-redeploy-unconfirmed"
          );
          expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);
        }
      }),
    { arbitrary: { runs: 30 } }
  );
});
