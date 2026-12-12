import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Ref, Schema } from "effect";

import { DeployStepError } from "../src/contracts.js";
import type { WorkerDrift, WorkerWarning } from "../src/contracts.js";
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
import { redeployStateVersions } from "../src/worker-drift.js";
import { readWorkerVersionSet } from "../src/worker-version-readback.js";
import { CloudflareFake } from "./fixtures/cloudflare-fake.js";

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
  it.effect.prop(
    "reads the newest deployment by parsed time from an oldest-first, mixed-precision list",
    {
      situation: LiveDeployment,
      uploads: Schema.Int.check(Schema.isBetween({ maximum: 5, minimum: 1 })),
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
        const times = history.map((deployment) => deployment.createdAt);

        expect(times).toStrictEqual(
          times.toSorted((left, right) => right - left)
        );
      }),
    { arbitrary: { runs: 60 } }
  );

  it.effect("records the driver's message on the deployments it writes", () =>
    Effect.gen(function* test() {
      const cloudflare = new CloudflareFake();
      cloudflare.upload(website.worker, "website-v1");
      cloudflare.upload(website.worker, "website-v2");

      const session = yield* cloudflare.session(driverRollbackMessage);
      yield* session.restore(website.worker, "website-v1");

      const [newest] = yield* session.history(website.worker);

      expect(newest?.message).toBe(driverRollbackMessage);
      expect(newest?.triggeredBy).toBe("deployment");
      expect(cloudflare.writes).toStrictEqual([
        { script: website.worker, version: "website-v1" },
      ]);
    })
  );
});

const Situation = Schema.Literals([
  "in-sync",
  "driver-rollback",
  "cloudflare-rollback",
  "hotfix",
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
    cloudflare.deploy(
      website.worker,
      [{ percentage: 100, version_id: "website-v1" }],
      {
        "workers/message": driverRollbackMessage,
        "workers/triggered_by": "deployment",
      }
    );
  } else if (situation === "cloudflare-rollback") {
    cloudflare.deploy(
      website.worker,
      [{ percentage: 100, version_id: "website-v1" }],
      { "workers/triggered_by": "rollback" }
    );
  } else if (situation === "hotfix") {
    cloudflare.upload(website.worker, "website-hotfix");
  } else if (situation === "split") {
    cloudflare.deploy(website.worker, [
      { percentage: 50, version_id: "website-v1" },
      { percentage: 50, version_id: "website-v2" },
    ]);
  } else if (situation === "unavailable") {
    cloudflare.failReads.add(website.worker);
  }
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

const expectedPlan = (
  situation: SituationValue,
  action: "noop" | "update",
  recorded: boolean,
  redeploy: boolean
): Expected => {
  if (situation === "unavailable") {
    return action === "update" || redeploy
      ? { kind: "refused", reason: "worker-live-version-read-refused" }
      : planned(
          [],
          [
            {
              reason: "worker-live-version-unread",
              resource: website.fqn,
              worker: website.worker,
            },
          ]
        );
  }

  if (situation === "split") {
    return {
      kind: "refused",
      reason: "previous-live-version-not-single-deployment",
    };
  }

  if (action === "update") {
    return planned();
  }

  if (situation === "empty") {
    return planned(
      [],
      [
        {
          reason: "worker-has-no-deployment",
          resource: website.fqn,
          worker: website.worker,
        },
      ]
    );
  }

  if (situation === "driver-rollback" || situation === "cloudflare-rollback") {
    return planned([
      {
        liveVersion: "website-v1",
        resource: website.fqn,
        stateVersion: "website-v2",
        worker: website.worker,
      },
    ]);
  }

  if (situation === "hotfix" && recorded) {
    return { kind: "refused", reason: "worker-live-version-out-of-band" };
  }

  return planned();
};

describe("planWorkers", () => {
  it.effect.prop(
    "classifies each Worker's live version against state and history",
    {
      action: Schema.Literals(["noop", "update"]),
      recorded: Schema.Boolean,
      redeploy: Schema.Boolean,
      situation: Situation,
    },
    ({ action, recorded, redeploy, situation }) =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        arrange(cloudflare, situation);
        cloudflare.upload(mischief.worker, "mischief-v1");

        const state = new Map<string, PersistedWorker>([
          [
            website.fqn,
            {
              versionId: recorded ? "website-v2" : undefined,
              workerName: website.worker,
            },
          ],
          [
            mischief.fqn,
            { versionId: "mischief-v1", workerName: mischief.worker },
          ],
        ]);

        const rows: readonly WorkerRow[] = [
          { action, fqn: website.fqn },
          { action: "noop", fqn: mischief.fqn },
          { action: "create", fqn: "RatStack/prod/Unborn" },
        ];

        const session = yield* cloudflare.session(driverRedeployMessage);

        const outcome = yield* Effect.exit(
          planWorkers(rows, reader(state), session, redeploy)
        );

        const expected = expectedPlan(situation, action, recorded, redeploy);

        if (expected.kind === "refused") {
          expect(failureOf(outcome)?.reason).toBe(expected.reason);
          expect(failureOf(outcome)?.keys).toStrictEqual([website.worker]);

          return;
        }

        expect(outcome).toStrictEqual(
          Exit.succeed({ drift: expected.drift, warnings: expected.warnings })
        );
      }),
    { arbitrary: { runs: 200 } }
  );
});

describe("captureRollbackPoint", () => {
  it.effect.prop(
    "records live versions by script name and fails closed only for Workers this apply mutates",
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
              [mischief.worker]: "mischief-v1",
              [website.worker]: "website-v1",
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
            Exit.succeed({ [mischief.worker]: "mischief-v1" })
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
  cloudflare.deploy(script, [{ percentage: 100, version_id: `${prefix}-v1` }], {
    "workers/message": driverRollbackMessage,
    "workers/triggered_by": "deployment",
  });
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
  function* redeployThenPreserve(cloudflare: CloudflareFake) {
    const session = yield* cloudflare.session(driverRedeployMessage);
    const completed = yield* Ref.make<readonly string[]>([]);

    return yield* redeployStateVersions(drift, session, {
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
            pending: [website.fqn, mischief.fqn],
            previousVersions: {
              [mischief.worker]: "mischief-v1",
              [website.worker]: "website-v1",
            },
            retainedOrphans: [],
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
    "a Worker already at its state version is confirmed without a write and reads back at once",
    () =>
      Effect.gen(function* test() {
        const cloudflare = new CloudflareFake();
        cloudflare.upload(website.worker, "website-v1");
        cloudflare.upload(website.worker, "website-v2");
        const session = yield* cloudflare.session(driverRedeployMessage);

        const confirmed = yield* redeployStateVersions(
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
          confirmed
        );

        expect(confirmed).toStrictEqual({ [website.worker]: "website-v2" });
        expect(cloudflare.writes).toStrictEqual([]);
        expect(readback.versions).toStrictEqual({
          [website.worker]: "website-v2",
        });
        expect(readback.checks[0]?.counts.attempts).toBe(1);
      })
  );
});
