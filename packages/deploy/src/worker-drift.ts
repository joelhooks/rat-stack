import { Effect, Option } from "effect";

import { DeployStepError } from "./contracts.js";
import type { WorkerDrift } from "./contracts.js";

export interface WorkerVersionObservation {
  readonly action: string;
  readonly liveVersion: string | undefined;
  readonly resource: string;
  readonly stateVersion: string | undefined;
  readonly worker: string;
}

export interface WorkerVersionSession<E, R> {
  readonly current: (
    worker: string
  ) => Effect.Effect<Option.Option<string>, E, R>;
  readonly restore: (
    worker: string,
    version: string
  ) => Effect.Effect<void, E, R>;
}

export const findWorkerDrift = (
  observations: readonly WorkerVersionObservation[]
): readonly WorkerDrift[] =>
  observations.flatMap(
    ({ action, liveVersion, resource, stateVersion, worker }) =>
      action === "noop" &&
      stateVersion !== undefined &&
      stateVersion.length > 0 &&
      liveVersion !== undefined &&
      liveVersion.length > 0 &&
      liveVersion !== stateVersion
        ? [{ liveVersion, resource, stateVersion, worker }]
        : []
  );

const unconfirmed = (worker: string) =>
  new DeployStepError({
    keys: [worker],
    reason: "state-version-redeploy-unconfirmed",
    step: "apply",
  });

export const redeployStateVersions = Effect.fn("redeployStateVersions")(
  function* redeployStateVersions<E, R>(
    drift: readonly WorkerDrift[],
    session: WorkerVersionSession<E, R>
  ) {
    const redeployed: string[] = [];

    for (const target of drift) {
      const current = yield* session
        .current(target.worker)
        .pipe(Effect.mapError(() => unconfirmed(target.worker)));

      if (Option.isNone(current) || current.value !== target.stateVersion) {
        yield* session.restore(target.worker, target.stateVersion).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Provider restore failures can carry credential-bearing request context; the operator error names only the Worker.
              new DeployStepError({
                keys: [target.worker],
                reason: "state-version-redeploy-refused",
                step: "apply",
              })
          )
        );
      }

      const live = yield* session
        .current(target.worker)
        .pipe(Effect.mapError(() => unconfirmed(target.worker)));

      if (Option.isNone(live) || live.value !== target.stateVersion) {
        return yield* unconfirmed(target.worker);
      }

      redeployed.push(target.resource);
    }

    return redeployed;
  }
);
