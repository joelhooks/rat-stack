import { Effect, Option } from "effect";

import { DeployStepError } from "./contracts.js";
import type { WorkerDrift, WorkerWarning } from "./contracts.js";
import { driverRollbackMessage, liveDeployment } from "./deployment-session.js";
import type { WorkerDeployment } from "./deployment-session.js";
import { runPoll } from "./poll-machine.js";
import type { RefusalReason } from "./refusals.js";

export type WorkerStanding =
  | { readonly kind: "in-sync" }
  | { readonly kind: "out-of-band"; readonly live: string }
  | { readonly kind: "split" }
  | {
      readonly corroborated: boolean;
      readonly kind: "rolled-back";
      readonly live: string;
      readonly target: string;
    }
  | { readonly kind: "undecided"; readonly why: WorkerWarning["reason"] };

export interface DriverEvidence {
  readonly applied: string | undefined;
  readonly corroborated: boolean;
  readonly rollbackPoint: string | undefined;
}

const firstSeen = (history: readonly WorkerDeployment[], version: string) => {
  const seen = history.flatMap((deployment) =>
    deployment.versions.some((entry) => entry.versionId === version)
      ? [deployment.createdAtMicros]
      : []
  );

  return seen.length === 0 ? undefined : Math.min(...seen);
};

export const classifyWorker = (
  history: readonly WorkerDeployment[],
  stateVersion: string | undefined,
  evidence: DriverEvidence
): WorkerStanding => {
  const live = liveDeployment(history);

  if (live.kind === "none") {
    return { kind: "undecided", why: "worker-has-no-deployment" };
  }

  if (live.kind === "split") {
    return { kind: "split" };
  }

  const expected =
    stateVersion ?? (evidence.corroborated ? evidence.applied : undefined);

  if (expected === undefined) {
    return { kind: "undecided", why: "worker-expected-version-unknown" };
  }

  if (live.versionId === expected) {
    return { kind: "in-sync" };
  }

  const driverRollback = live.deployment.message === driverRollbackMessage;

  if (
    driverRollback &&
    evidence.rollbackPoint === live.versionId &&
    evidence.applied === expected
  ) {
    return {
      corroborated: evidence.corroborated,
      kind: "rolled-back",
      live: live.versionId,
      target: expected,
    };
  }

  const liveSeen = firstSeen(history, live.versionId);
  const expectedSeen = firstSeen(history, expected);

  if (
    !driverRollback &&
    liveSeen !== undefined &&
    expectedSeen !== undefined &&
    liveSeen > expectedSeen
  ) {
    return { kind: "out-of-band", live: live.versionId };
  }

  return { kind: "undecided", why: "worker-drift-unproven" };
};

export type WorkerHistoryRead =
  | { readonly history: readonly WorkerDeployment[]; readonly kind: "read" }
  | { readonly kind: "unread" };

export interface WorkerObservation {
  readonly action: string;
  readonly evidence: DriverEvidence;
  readonly read: WorkerHistoryRead;
  readonly resource: string;
  readonly stateVersion: string | undefined;
  readonly worker: string;
}

export interface WorkerRefusal {
  readonly reason: RefusalReason;
  readonly resources: readonly string[];
  readonly workers: readonly string[];
}

export interface WorkerDecision {
  readonly drift: readonly WorkerDrift[];
  readonly refusal: WorkerRefusal | undefined;
  readonly warnings: readonly WorkerWarning[];
}

const refusalPrecedence: readonly RefusalReason[] = [
  "worker-live-version-out-of-band",
  "previous-live-version-not-single-deployment",
  "worker-live-version-read-refused",
];

export const decideWorkers = (
  observations: readonly WorkerObservation[],
  redeployRolledBack: boolean
): WorkerDecision => {
  const drift: WorkerDrift[] = [];
  const warnings: WorkerWarning[] = [];
  const refused = new Map<RefusalReason, WorkerObservation[]>();

  const refuse = (reason: RefusalReason, observation: WorkerObservation) => {
    refused.set(reason, [...(refused.get(reason) ?? []), observation]);
  };

  for (const observation of observations) {
    const { read, resource, worker } = observation;
    const mutating = observation.action !== "noop";

    if (read.kind === "unread") {
      if (mutating || redeployRolledBack) {
        refuse("worker-live-version-read-refused", observation);
      } else {
        warnings.push({
          reason: "worker-live-version-unread",
          resource,
          worker,
        });
      }

      continue;
    }

    const standing = classifyWorker(
      read.history,
      observation.stateVersion,
      observation.evidence
    );

    if (
      standing.kind === "split" ||
      (mutating &&
        standing.kind === "undecided" &&
        standing.why === "worker-has-no-deployment")
    ) {
      refuse("previous-live-version-not-single-deployment", observation);
      continue;
    }

    if (mutating) {
      continue;
    }

    if (
      standing.kind === "rolled-back" &&
      !standing.corroborated &&
      redeployRolledBack
    ) {
      warnings.push({ reason: "worker-drift-unproven", resource, worker });
    } else if (standing.kind === "rolled-back") {
      drift.push({
        liveVersion: standing.live,
        resource,
        stateVersion: standing.target,
        worker,
      });
    } else if (standing.kind === "out-of-band") {
      refuse("worker-live-version-out-of-band", observation);
    } else if (standing.kind === "undecided") {
      warnings.push({ reason: standing.why, resource, worker });
    }
  }

  const reason = refusalPrecedence.find((candidate) => refused.has(candidate));
  const blocking = reason === undefined ? [] : (refused.get(reason) ?? []);

  return {
    drift,
    refusal:
      reason === undefined
        ? undefined
        : {
            reason,
            resources: blocking.map((entry) => entry.resource),
            workers: blocking.map((entry) => entry.worker),
          },
    warnings,
  };
};

export interface WorkerVersionSession<E, R> {
  readonly current: (
    worker: string
  ) => Effect.Effect<Option.Option<string>, E, R>;
  readonly restore: (
    worker: string,
    version: string
  ) => Effect.Effect<void, E, R>;
}

export interface RedeployOptions<R> {
  readonly deadlineMs: number;
  readonly initialDelayMs: number;
  readonly maximumDelayMs: number;
  readonly onRestored: (resource: string) => Effect.Effect<void, never, R>;
}

const redeployFailure = (reason: RefusalReason, worker: string) =>
  new DeployStepError({ keys: [worker], reason, step: "apply" });

export const redeployStateVersions = Effect.fn("redeployStateVersions")(
  function* redeployStateVersions<E, R, RR>(
    drift: readonly WorkerDrift[],
    session: WorkerVersionSession<E, R>,
    options: RedeployOptions<RR>
  ) {
    const versions: Record<string, string> = {};
    const confirmedWithoutWrite: string[] = [];

    for (const target of drift) {
      const current = yield* session
        .current(target.worker)
        .pipe(
          Effect.mapError(() =>
            redeployFailure("worker-deployment-read-refused", target.worker)
          )
        );

      if (Option.isNone(current) || current.value !== target.stateVersion) {
        yield* session
          .restore(target.worker, target.stateVersion)
          .pipe(
            Effect.mapError(() =>
              redeployFailure("state-version-redeploy-refused", target.worker)
            )
          );
        yield* options.onRestored(target.resource);
      } else {
        confirmedWithoutWrite.push(target.resource);
      }

      const { attempts } = yield* runPoll(
        (remainingMs) =>
          session.current(target.worker).pipe(
            Effect.timeout(Math.max(1, remainingMs)),
            Effect.orElseSucceed(() => Option.none<string>()),
            Effect.map((observed) => ({
              observation: Option.getOrUndefined(observed),
              settled: Option.contains(observed, target.stateVersion),
            }))
          ),
        options
      );

      if (attempts.at(-1)?.observation !== target.stateVersion) {
        return yield* redeployFailure(
          "state-version-redeploy-unconfirmed",
          target.worker
        );
      }

      versions[target.worker] = target.stateVersion;
    }

    return { confirmedWithoutWrite, versions };
  }
);
