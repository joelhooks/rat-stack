import { Approval } from "@rat-stack/capability/approval";
import { AuthProviders } from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { collectAuthProviders } from "alchemy/Alchemist/AuthRegistry";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { ArtifactStore, createArtifactStore } from "alchemy/Artifacts";
import { getAuthProvider } from "alchemy/Auth/AuthProvider";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStore, ProfileStoreLive } from "alchemy/Auth/Profile";
import { Interaction, layerNonInteractive } from "alchemy/Interaction";
import { State } from "alchemy/State/State";
import {
  Cause,
  Clock,
  Config,
  Context,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Ref,
  Result,
  Schema,
} from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { summarizeApply } from "./apply-receipt.js";
import { measuredCheck, postDeployChecks } from "./checks.js";
import { DeployStepError } from "./contracts.js";
import type {
  ApplyReceipt,
  WorkerWarning,
  DeployInput,
  PreparedPlan,
  WorkerDrift,
} from "./contracts.js";
import { DeployRunner } from "./deploy-runner.js";
import {
  deploymentSession,
  driverRedeployMessage,
  NativeCredentialSchema,
} from "./deployment-session.js";
import type { WorkerDeploymentSession } from "./deployment-session.js";
import { validateDeployInputs } from "./inputs.js";
import { callApprovalContext, capabilityInteraction } from "./interaction.js";
import { classifyPlan, planRows } from "./plan.js";
import { applyWithProviderEvidence } from "./provider-errors.js";
import { ReceiptStore } from "./receipt-store.js";
import type { RefusalReason } from "./refusals.js";
import { watchVerdict } from "./watch.js";
import { decideWorkers, redeployStateVersions } from "./worker-drift.js";
import type { WorkerObservation } from "./worker-drift.js";
import {
  readWorkerVersionSet,
  WorkerAttributes,
  workerVersionRetryDefaults,
} from "./worker-version-readback.js";

type NativeCredential = typeof NativeCredentialSchema.Type;

const ZoneList = Schema.Struct({
  result: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String })
  ),
  success: Schema.Boolean,
});

const ApiList = Schema.Struct({
  result: Schema.Array(Schema.Struct({ id: Schema.String })),
  success: Schema.Boolean,
});

const stepError = (
  step: DeployStepError["step"],
  reason: RefusalReason,
  keys: readonly string[] = []
) => new DeployStepError({ keys, reason, step });

export interface WorkerRow {
  readonly action: string;
  readonly fqn: string;
}

export interface PersistedWorker {
  readonly versionId: string | undefined;
  readonly workerName: string;
}

export type ReadWorkerState = (
  fqn: string
) => Effect.Effect<PersistedWorker | undefined, DeployStepError>;

export const observeWorkers = Effect.fn("observeWorkers")(
  function* observeWorkers(
    rows: readonly WorkerRow[],
    readState: ReadWorkerState,
    session: WorkerDeploymentSession,
    lastApply: ApplyReceipt | undefined,
    corroborated: boolean
  ) {
    const observations: WorkerObservation[] = [];

    for (const row of rows) {
      if (row.action === "create") {
        continue;
      }

      const persisted = yield* readState(row.fqn);

      if (persisted === undefined) {
        continue;
      }

      const history = yield* session
        .history(persisted.workerName)
        .pipe(Effect.result);

      observations.push({
        action: row.action,
        evidence: {
          applied:
            lastApply?.versions[persisted.workerName] ??
            lastApply?.targetVersions?.[persisted.workerName],
          corroborated,
          rollbackPoint: lastApply?.previousVersions?.[persisted.workerName],
        },
        read: Result.isSuccess(history)
          ? { history: history.success, kind: "read" }
          : { kind: "unread" },
        resource: row.fqn,
        stateVersion: persisted.versionId,
        worker: persisted.workerName,
      });
    }

    return observations;
  }
);

export interface ReceiptPin {
  readonly commitSha: string | undefined;
  readonly contentGeneration: string;
}

export const corroborates = (
  receipt: ApplyReceipt | undefined,
  pin: ReceiptPin | undefined
) =>
  receipt !== undefined &&
  pin !== undefined &&
  pin.commitSha !== undefined &&
  receipt.commitSha === pin.commitSha &&
  receipt.contentGeneration === pin.contentGeneration;

export const planWorkers = Effect.fn("planWorkers")(function* planWorkers(
  rows: readonly WorkerRow[],
  readState: ReadWorkerState,
  session: WorkerDeploymentSession,
  redeployRolledBack: boolean,
  lastApply?: ApplyReceipt,
  pin?: ReceiptPin
) {
  const decision = decideWorkers(
    yield* observeWorkers(
      rows,
      readState,
      session,
      lastApply,
      corroborates(lastApply, pin)
    ),
    redeployRolledBack
  );

  if (decision.refusal !== undefined) {
    return yield* new DeployStepError({
      keys: decision.refusal.workers,
      reason: decision.refusal.reason,
      resources: decision.refusal.resources,
      step: "plan",
      warnings: decision.warnings,
    });
  }

  return { drift: decision.drift, warnings: decision.warnings };
});

export const captureRollbackPoint = Effect.fn("captureRollbackPoint")(
  function* captureRollbackPoint(
    rows: readonly WorkerRow[],
    readState: ReadWorkerState,
    session: WorkerDeploymentSession,
    redeploying: ReadonlySet<string>
  ) {
    const prior: Record<string, string> = {};
    const steady: Record<string, string> = {};
    const warnings: WorkerWarning[] = [];

    for (const row of rows) {
      if (row.action === "create") {
        continue;
      }

      const persisted = yield* readState(row.fqn).pipe(
        Effect.mapError(() =>
          stepError("apply", "previous-version-readback-refused", [row.fqn])
        )
      );

      if (persisted === undefined) {
        continue;
      }

      const mutating = row.action !== "noop" || redeploying.has(row.fqn);

      const live = yield* session
        .current(persisted.workerName)
        .pipe(Effect.result);

      if (Result.isFailure(live)) {
        if (mutating) {
          return yield* stepError(
            "apply",
            "previous-live-version-readback-refused",
            [persisted.workerName]
          );
        }

        warnings.push({
          reason: "worker-live-version-unread",
          resource: row.fqn,
          worker: persisted.workerName,
        });

        continue;
      }

      if (Option.isNone(live.success)) {
        if (mutating) {
          return yield* stepError(
            "apply",
            "previous-live-version-not-single-deployment",
            [persisted.workerName]
          );
        }

        continue;
      }

      prior[persisted.workerName] = live.success.value;

      if (!mutating) {
        steady[persisted.workerName] = live.success.value;
      }
    }

    return { previousVersions: prior, steadyVersions: steady, warnings };
  }
);

export interface ApplyProgress {
  readonly completed: readonly string[];
  readonly contentGeneration: Option.Option<string>;
  readonly pending: readonly string[];
  readonly previousVersions: Readonly<Record<string, string>>;
  readonly retainedOrphans: readonly string[];
  readonly targetVersions: Readonly<Record<string, string>>;
  readonly warnings: readonly WorkerWarning[];
}

export const preserveApplyEvidence = <E>(
  cause: Cause.Cause<E>,
  progress: ApplyProgress
): Effect.Effect<ApplyReceipt, E> => {
  if (Cause.hasInterrupts(cause)) {
    return Effect.interrupt;
  }

  if (progress.completed.length === 0) {
    return Effect.failCause(cause);
  }

  const partial = {
    notUpdated: progress.pending.filter(
      (resource) => !progress.completed.includes(resource)
    ),
    ...Option.match(progress.contentGeneration, {
      onNone: () => ({}),
      onSome: (generation) => ({ contentGeneration: generation }),
    }),
    outcome: "partial",
    previousVersions: progress.previousVersions,
    retainedOrphans: progress.retainedOrphans,
    targetVersions: progress.targetVersions,
    updated: progress.completed,
    versions: {},
  } satisfies ApplyReceipt;

  const withWarnings: ApplyReceipt =
    progress.warnings.length === 0
      ? partial
      : { ...partial, warnings: progress.warnings };

  return Effect.succeed(
    Option.match(
      Option.filter(Cause.findErrorOption(cause), Schema.is(DeployStepError)),
      {
        onNone: (): ApplyReceipt => withWarnings,
        onSome: (error): ApplyReceipt => ({
          ...withWarnings,
          failure: { keys: error.keys, reason: error.reason },
        }),
      }
    )
  );
};

export interface FailedApply {
  readonly readState: ReadWorkerState;
  readonly rows: readonly WorkerRow[];
  readonly session: WorkerDeploymentSession;
  readonly summary: ApplyReceipt;
  readonly targets: Readonly<Record<string, string>>;
  readonly warnings: readonly WorkerWarning[];
}

export const failedApplyReceipt = Effect.fn("failedApplyReceipt")(
  function* failedApplyReceipt(failed: FailedApply) {
    const landed: Record<string, string> = {};

    for (const row of failed.rows) {
      if (row.action === "noop" || !failed.summary.updated.includes(row.fqn)) {
        continue;
      }

      const persisted = yield* failed.readState(row.fqn).pipe(Effect.option);

      if (Option.isNone(persisted) || persisted.value === undefined) {
        continue;
      }

      const { versionId, workerName } = persisted.value;

      const live =
        versionId === undefined
          ? yield* failed.session.current(workerName).pipe(
              Effect.option,
              Effect.map((read) => Option.flatten(read))
            )
          : Option.some(versionId);

      if (Option.isSome(live)) {
        landed[workerName] = live.value;
      }
    }

    const receipt: ApplyReceipt = {
      ...failed.summary,
      targetVersions: { ...failed.targets, ...landed },
    };

    return failed.warnings.length === 0
      ? receipt
      : { ...receipt, warnings: failed.warnings };
  }
);

const workerRows = (value: Alchemist.StackPlan): readonly WorkerRow[] =>
  value.resources
    .filter((resource) => resource.resourceType === "Cloudflare.Worker")
    .map((resource) => ({ action: resource.action, fqn: resource.fqn }));

const workerStateReader = Effect.fn("workerStateReader")(
  function* workerStateReader(value: Alchemist.StackPlan) {
    const state = yield* State.pipe(Effect.provideContext(value.context));

    const store = yield* state;

    const read: ReadWorkerState = (fqn) =>
      store.get({ ...value.stack, fqn, stack: value.stack.name }).pipe(
        Effect.mapError(() =>
          stepError("plan", "worker-state-read-refused", [fqn])
        ),
        Effect.flatMap((persisted) =>
          persisted === undefined || !("attr" in persisted)
            ? Effect.undefined
            : Schema.decodeUnknownEffect(WorkerAttributes)(persisted.attr).pipe(
                Effect.map((worker): PersistedWorker => ({
                  versionId: worker.versionId,
                  workerName: worker.workerName,
                })),
                Effect.mapError(() =>
                  stepError("plan", "worker-state-read-refused", [fqn])
                )
              )
        )
      );

    return { read, store };
  }
);

export const profileCredential = Effect.fn("profileCredential")(
  function* profileCredential(profile: string, entrypoint: string) {
    const registry = yield* collectAuthProviders({
      envFile: Option.some("../../packages/deploy/empty.env"),
      main: entrypoint,
      profile,
    });

    const auth = yield* getAuthProvider<
      { readonly method: string },
      NativeCredential
    >("Cloudflare").pipe(Effect.provideService(AuthProviders, registry));

    const store = yield* ProfileStore;

    const resolved = yield* auth.read(
      profile,
      store.loadProviderConfig(auth, profile),
      (updated) =>
        store
          .setProviderConfig(profile, "Cloudflare", updated)
          .pipe(Effect.orDie)
    );

    const credential = yield* Schema.decodeEffect(NativeCredentialSchema)(
      resolved
    );

    return { ...credential, accountId: Redacted.make(credential.accountId) };
  }
);

const credentialHeaders = (
  credential: Effect.Success<ReturnType<typeof profileCredential>>
) => {
  if (credential.type === "apiKey") {
    return {
      "X-Auth-Email": Redacted.value(credential.email),
      "X-Auth-Key": Redacted.value(credential.apiKey),
    };
  }

  return {
    Authorization: `Bearer ${Redacted.value(credential.type === "apiToken" ? credential.apiToken : credential.accessToken)}`,
  };
};

export const preflightPermissions = Effect.fn("preflightPermissions")(
  function* preflightPermissions(
    credential: Effect.Success<ReturnType<typeof profileCredential>>
  ) {
    const client = yield* HttpClient.HttpClient;

    const get = (path: string) =>
      client.execute(
        HttpClientRequest.get(
          `https://api.cloudflare.com/client/v4${path}`
        ).pipe(HttpClientRequest.setHeaders(credentialHeaders(credential)))
      );

    const zonesResponse = yield* get("/zones?name=ratstack.sh&per_page=50");

    const zones =
      yield* HttpClientResponse.schemaBodyJson(ZoneList)(zonesResponse);

    const zone = zones.result.find((item) => item.name === "ratstack.sh");

    if (zonesResponse.status !== 200 || !zones.success || zone === undefined) {
      return yield* stepError("preflight", "zone-read-refused");
    }

    const redirects = yield* get(
      `/zones/${zone.id}/rulesets?phase=http_request_dynamic_redirect`
    );

    const redirectList =
      yield* HttpClientResponse.schemaBodyJson(ApiList)(redirects);

    if (redirects.status !== 200 || !redirectList.success) {
      return yield* stepError(
        "preflight",
        "redirect-phase-ruleset-list-refused"
      );
    }

    const scripts = yield* get(
      `/accounts/${Redacted.value(credential.accountId)}/workers/scripts`
    );

    const scriptList =
      yield* HttpClientResponse.schemaBodyJson(ApiList)(scripts);

    if (scripts.status !== 200 || !scriptList.success) {
      return yield* stepError("preflight", "worker-scripts-list-refused");
    }

    return true;
  },
  Effect.mapError((failure) =>
    Schema.is(DeployStepError)(failure)
      ? failure
      : stepError("preflight", "credential-preflight-did-not-complete")
  )
);

export const localLayer = (
  entrypoint: string,
  schemaPath: string,
  baseUrl: string
) =>
  Layer.effect(
    DeployRunner,
    Effect.gen(function* makeLocalRunner() {
      const fs = yield* FileSystem.FileSystem;
      const client = yield* HttpClient.HttpClient;
      const receipts = yield* ReceiptStore;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const planned = yield* Ref.make<
        Option.Option<{
          readonly drift: readonly WorkerDrift[];
          readonly snapshot: Alchemist.StackPlan;
        }>
      >(Option.none());

      const pinned = yield* Ref.make<
        Option.Option<Effect.Success<ReturnType<typeof profileCredential>>>
      >(Option.none());

      const contentGeneration = yield* Ref.make(Option.none<string>());
      const previousContentGeneration = yield* Ref.make(Option.none<string>());

      const previousVersions = yield* Ref.make<
        Readonly<Record<string, string>>
      >({});

      const targetVersions = yield* Ref.make<Readonly<Record<string, string>>>(
        {}
      );

      const applyWarnings = yield* Ref.make<readonly WorkerWarning[]>([]);
      const checkoutHead = yield* Ref.make(Option.none<string>());

      const completed = yield* Ref.make<readonly string[]>([]);
      const retainedOrphans = yield* Ref.make<readonly string[]>([]);
      const pendingResources = yield* Ref.make<readonly string[]>([]);

      const source = Effect.fn("local.source")(
        function* source() {
          const head = yield* spawner.string(
            ChildProcess.make("git", ["rev-parse", "HEAD"])
          );

          const status = yield* spawner.string(
            ChildProcess.make("git", [
              "status",
              "--porcelain=v1",
              "--untracked-files=normal",
            ])
          );

          yield* Ref.set(checkoutHead, Option.some(head.trim()));

          return {
            changed: status
              .split("\n")
              .filter((line) => line.trim().length > 0)
              .map((line) => line.slice(3)),
            head: head.trim(),
          };
        },
        Effect.mapError(() => stepError("source", "checkout-state-unreadable"))
      );

      const preflight = Effect.fn("local.preflight")(
        function* preflight(input: DeployInput) {
          const schema = yield* fs.readFileString(schemaPath);

          const keys = yield* validateDeployInputs(schema).pipe(
            Effect.mapError((failure) =>
              Schema.is(DeployStepError)(failure)
                ? failure
                : stepError("preflight", "required-production-inputs-invalid")
            )
          );

          const profile = yield* Config.String("ALCHEMY_PROFILE");

          if (profile !== input.profile) {
            return yield* stepError(
              "preflight",
              "profile-does-not-match-deploy-input",
              ["ALCHEMY_PROFILE"]
            );
          }

          for (const key of [
            "CLOUDFLARE_API_TOKEN",
            "CLOUDFLARE_API_KEY",
            "CLOUDFLARE_EMAIL",
            "CLOUDFLARE_ACCOUNT_ID",
            "CI",
          ]) {
            const supplied = yield* Config.String(key).pipe(Config.option);

            if (Option.isSome(supplied)) {
              return yield* stepError(
                "preflight",
                "environment-must-not-override-profile",
                [key]
              );
            }
          }

          const credential = yield* profileCredential(
            input.profile,
            entrypoint
          ).pipe(
            Effect.mapError(() =>
              stepError("preflight", "profile-credential-unavailable")
            )
          );

          const manifest = yield* fs
            .readFileString("../../apps/site/dist/content/manifest.json")
            .pipe(
              Effect.flatMap(
                Schema.decodeEffect(
                  Schema.fromJsonString(
                    Schema.Struct({ generation: Schema.NonEmptyString })
                  )
                )
              ),
              Effect.mapError(() =>
                stepError(
                  "preflight",
                  "built-content-manifest-unavailable-run-full-build"
                )
              )
            );

          yield* Ref.set(contentGeneration, Option.some(manifest.generation));
          yield* Ref.set(pinned, Option.some(credential));

          yield* preflightPermissions(credential);

          return keys;
        },
        Effect.mapError((failure) =>
          Schema.is(DeployStepError)(failure)
            ? failure
            : stepError("preflight", "credential-preflight-did-not-complete")
        )
      );

      const plan = Effect.fn("local.plan")(function* plan(input: DeployInput) {
        const snapshot = yield* Alchemist.importStack(entrypoint).pipe(
          Effect.flatMap((stack) =>
            Alchemist.plan({
              envFile: "../../packages/deploy/empty.env",
              operation: "deploy",
              profile: input.profile,
              stack,
              stage: "prod",
              updateStateStore: false,
            })
          ),
          Alchemist.onEvent((event) =>
            event.type === "state.bootstrap.started"
              ? Effect.die(stepError("plan", "state-store-mutation-refused"))
              : Effect.void
          ),
          Effect.mapError(() => stepError("plan", "alchemy-plan-refused"))
        );

        yield* Ref.set(completed, []);
        yield* Ref.set(retainedOrphans, []);
        yield* Ref.set(
          pendingResources,
          [...snapshot.resources, ...snapshot.actions].flatMap((row) =>
            row.action === "noop" ? [] : [row.fqn]
          )
        );
        yield* Ref.set(planned, Option.none());

        const generation = yield* Ref.get(contentGeneration);

        if (Option.isNone(generation)) {
          return yield* stepError("plan", "content-version-not-pinned");
        }

        const credential = yield* Ref.get(pinned);

        if (Option.isNone(credential)) {
          return yield* stepError("plan", "profile-not-pinned");
        }

        const session = yield* deploymentSession(
          credential.value,
          driverRedeployMessage
        );

        const { read } = yield* workerStateReader(snapshot);

        const lastApply = yield* receipts
          .readApply(input.profile)
          .pipe(Effect.option);

        const { drift, warnings } = yield* planWorkers(
          workerRows(snapshot),
          read,
          session,
          input.redeployRolledBack === true,
          Option.getOrUndefined(lastApply)?.receipt,
          { commitSha: input.expectSha, contentGeneration: generation.value }
        );

        yield* Ref.set(planned, Option.some({ drift, snapshot }));

        return {
          drift,
          warnings,
          receipt: {
            contentGeneration: generation.value,
            notUpdated: yield* Ref.get(pendingResources),
            outcome: "prepared",
            retainedOrphans: [],
            updated: [],
            versions: {},
          },
          rows: planRows(snapshot.native),
        } satisfies PreparedPlan;
      });

      const apply = Effect.fn("local.apply")(function* apply(
        input: DeployInput
      ) {
        const approved = yield* Ref.modify(planned, (current) => [
          current,
          Option.none(),
        ]);

        if (Option.isNone(approved) || input.mode !== "prod") {
          return yield* stepError("apply", "no-approved-plan");
        }

        const { drift, snapshot: value } = approved.value;

        const classified = classifyPlan(
          value.native,
          input.allow,
          input.ownerApproved
        );

        if (classified.outcome !== "pass") {
          return yield* stepError("apply", "plan-not-approved");
        }

        const redeployTargets = input.redeployRolledBack === true ? drift : [];

        const redeployedWorkers = new Set(
          redeployTargets.map((target) => target.resource)
        );

        const intended = [
          ...[...value.resources, ...value.actions].flatMap((row) =>
            row.action === "noop" ? [] : [row.fqn]
          ),
          ...redeployedWorkers,
        ];

        yield* Ref.update(pendingResources, (rows) => [
          ...new Set([...rows, ...redeployedWorkers]),
        ]);

        const interaction = yield* capabilityInteraction;
        const generation = yield* Ref.get(contentGeneration);
        const credential = yield* Ref.get(pinned);

        if (Option.isNone(generation) || Option.isNone(credential)) {
          return yield* stepError("apply", "build-and-profile-not-pinned");
        }

        const session = yield* deploymentSession(
          credential.value,
          driverRedeployMessage
        );

        const { read, store } = yield* workerStateReader(value);

        const commitField = Option.match(yield* Ref.get(checkoutHead), {
          onNone: () => ({}),
          onSome: (sha) => ({ commitSha: sha }),
        });

        const {
          previousVersions: prior,
          steadyVersions,
          warnings: captureWarnings,
        } = yield* captureRollbackPoint(
          workerRows(value),
          read,
          session,
          redeployedWorkers
        );

        const targets = {
          ...steadyVersions,
          ...Object.fromEntries(
            redeployTargets.map((target) => [
              target.worker,
              target.stateVersion,
            ])
          ),
        };

        yield* Ref.set(previousVersions, prior);
        yield* Ref.set(targetVersions, targets);
        yield* Ref.set(applyWarnings, captureWarnings);

        const previousContent = yield* client
          .execute(
            HttpClientRequest.get(
              `${baseUrl}/?__rat_recovery=${yield* Clock.currentTimeMillis}`
            ).pipe(
              HttpClientRequest.setHeaders({
                accept: "text/markdown",
                "accept-encoding": "identity",
              })
            )
          )
          .pipe(Effect.timeout(15_000), Effect.result);

        const previousGeneration =
          Result.isSuccess(previousContent) &&
          previousContent.success.status === 200
            ? previousContent.success.headers.etag?.match(
                /^(?:W\/)?"(?<generation>[a-f0-9]{64}):default:%2F"$/u
              )?.groups?.generation
            : undefined;

        yield* Ref.set(
          previousContentGeneration,
          Option.fromUndefinedOr(previousGeneration)
        );

        const replacements = yield* Effect.forEach(
          Object.values(value.native.resources).filter(
            (node) => node.action === "replace"
          ),
          (node) =>
            Schema.decodeUnknownEffect(
              Schema.Struct({
                FQN: Schema.String,
                RemovalPolicy: Schema.Literals(["retain", "destroy"]),
              })
            )(node.resource)
        ).pipe(
          Effect.mapError(() =>
            stepError("apply", "replacement-removal-policy-invalid")
          )
        );

        const retainedReplacementFqns = new Set(
          replacements.flatMap((resource) =>
            resource.RemovalPolicy === "retain" ? [resource.FQN] : []
          )
        );

        const versionDeadline = yield* Config.Int(
          "DEPLOY_WORKER_VERSION_DEADLINE_MS"
        ).pipe(
          Config.withDefault(workerVersionRetryDefaults.deadlineMs),
          Effect.mapError(() =>
            stepError("apply", "worker-version-deadline-invalid", [
              "DEPLOY_WORKER_VERSION_DEADLINE_MS",
            ])
          )
        );

        yield* Schema.decodeEffect(
          Schema.Int.check(Schema.isBetween({ maximum: 600_000, minimum: 0 }))
        )(versionDeadline).pipe(
          Effect.mapError(() =>
            stepError("apply", "worker-version-deadline-invalid", [
              "DEPLOY_WORKER_VERSION_DEADLINE_MS",
            ])
          )
        );

        yield* receipts.saveApply(input.profile, {
          ...commitField,
          contentGeneration: generation.value,
          notUpdated: intended,
          outcome: "prepared",
          previousContentGeneration: previousGeneration,
          previousVersions: prior,
          profile: input.profile,
          retainedOrphans: [],
          targetVersions: targets,
          updated: [],
          versions: {},
        });

        const { exit, providerErrors } = yield* applyWithProviderEvidence(
          (observedClient) =>
            Alchemist.apply({
              ...value,
              context: Context.add(
                Context.add(
                  value.context,
                  HttpClient.HttpClient,
                  observedClient
                ),
                Interaction,
                interaction
              ),
            }),
          Option.getOrElse(
            Context.getOption(value.context, HttpClient.HttpClient),
            () => client
          ),
          (event) =>
            event.type === "apply.resource.status" &&
            [
              "created",
              "updated",
              "adopted",
              "deleted",
              "orphaned",
              "replaced",
              "ran",
              "skipped",
            ].includes(event.status)
              ? Ref.update(completed, (rows) =>
                  rows.includes(event.fqn) ? rows : [...rows, event.fqn]
                ).pipe(
                  Effect.andThen(
                    event.status === "orphaned"
                      ? Ref.update(retainedOrphans, (rows) => [
                          ...new Set([...rows, event.fqn]),
                        ])
                      : Effect.void
                  )
                )
              : Effect.void,
          Object.values(credentialHeaders(credential.value)).flatMap(
            (header) => [header, header.replace(/^Bearer\s+/iu, "")]
          )
        );

        const diagnosticFields =
          providerErrors.length === 0 ? {} : { providerErrors };

        const redeployed =
          Exit.isSuccess(exit) && redeployTargets.length > 0
            ? yield* redeployStateVersions(redeployTargets, session, {
                ...workerVersionRetryDefaults,
                deadlineMs: versionDeadline,
                onRestored: (resource) =>
                  Ref.update(completed, (rows) =>
                    rows.includes(resource) ? rows : [...rows, resource]
                  ),
              })
            : { confirmedWithoutWrite: [], versions: {} };

        const updated = yield* Ref.get(completed);

        if (Exit.isFailure(exit)) {
          if (Cause.hasInterrupts(exit.cause)) {
            return yield* Effect.interrupt;
          }

          const failureOutcome = Cause.hasDies(exit.cause)
            ? "crashed"
            : "failed";

          const failedReceipt = yield* failedApplyReceipt({
            readState: read,
            rows: workerRows(value),
            session,
            summary: summarizeApply(
              intended,
              updated,
              failureOutcome,
              yield* Ref.get(retainedOrphans)
            ),
            targets,
            warnings: captureWarnings,
          });

          return {
            ...failedReceipt,
            ...diagnosticFields,
            ...commitField,
            contentGeneration: generation.value,
            previousVersions: prior,
          };
        }

        const appliedAt = yield* Clock.currentTimeMillis;

        yield* Ref.update(retainedOrphans, (rows) => [
          ...new Set([
            ...rows,
            ...updated.flatMap((fqn) =>
              retainedReplacementFqns.has(fqn)
                ? [`${fqn}#previous-generation`]
                : []
            ),
          ]),
        ]);

        const touched = (fqn: string, action: string) =>
          action !== "noop" || redeployedWorkers.has(fqn);

        const workers = yield* Effect.forEach(
          value.resources.filter(
            (resource) =>
              resource.resourceType === "Cloudflare.Worker" &&
              touched(resource.fqn, resource.action)
          ),
          (row) =>
            store
              .get({ ...value.stack, fqn: row.fqn, stack: value.stack.name })
              .pipe(
                Effect.mapError(() =>
                  stepError("apply", "version-readback-refused")
                ),
                Effect.map((persisted) => ({
                  action: row.action,
                  attributes:
                    persisted !== undefined && "attr" in persisted
                      ? persisted.attr
                      : undefined,
                }))
              )
        );

        const readback = yield* readWorkerVersionSet(
          workers,
          prior,
          (worker) =>
            session
              .current(worker)
              .pipe(
                Effect.mapError(() =>
                  stepError("apply", "live-version-readback-refused")
                )
              ),
          { ...workerVersionRetryDefaults, deadlineMs: versionDeadline },
          redeployed.versions
        );

        const summary = summarizeApply(
          intended,
          updated,
          "success",
          yield* Ref.get(retainedOrphans),
          redeployed.confirmedWithoutWrite
        );

        const receipt: ApplyReceipt = {
          ...summary,
          ...commitField,
          appliedAt,
          contentGeneration: generation.value,
          previousVersions: prior,
          targetVersions: targets,
          untouched: Object.keys(steadyVersions),
          versionReadbacks: readback.checks,
          versions: {
            ...steadyVersions,
            ...readback.versions,
          },
        };

        return captureWarnings.length === 0
          ? receipt
          : { ...receipt, warnings: captureWarnings };
      });

      const checks = Effect.fn("local.checks")(function* checks(
        receipt: ApplyReceipt
      ) {
        if (
          receipt.contentGeneration === undefined ||
          receipt.appliedAt === undefined
        ) {
          return yield* stepError("checks", "content-version-not-pinned");
        }

        const results = yield* postDeployChecks(
          baseUrl,
          receipt.contentGeneration,
          receipt.appliedAt
        );

        results.push(...(receipt.versionReadbacks ?? []));

        const credential = yield* Ref.get(pinned);

        if (Option.isNone(credential)) {
          return yield* stepError("checks", "profile-not-pinned");
        }

        const session = yield* deploymentSession(
          credential.value,
          driverRedeployMessage
        );

        const untouched = new Set(receipt.untouched);

        for (const [worker, version] of Object.entries(receipt.versions)) {
          if (untouched.has(worker)) {
            continue;
          }

          results.push(
            yield* measuredCheck(
              `worker-version:${worker}`,
              session
                .current(worker)
                .pipe(Effect.map((live) => Option.contains(live, version)))
            )
          );
        }

        return results;
      });

      const services =
        yield* Effect.context<
          Effect.Services<
            | ReturnType<typeof preflight>
            | ReturnType<typeof plan>
            | ReturnType<typeof checks>
          >
        >();

      return DeployRunner.of({
        apply: Effect.fn("DeployRunner.apply")((input) =>
          Approval.pipe(
            Effect.flatMap((approval) =>
              apply(input).pipe(
                Effect.catchCause((cause) =>
                  Effect.gen(function* collectApplyProgress() {
                    return yield* preserveApplyEvidence(cause, {
                      completed: yield* Ref.get(completed),
                      contentGeneration: yield* Ref.get(contentGeneration),
                      pending: yield* Ref.get(pendingResources),
                      previousVersions: yield* Ref.get(previousVersions),
                      retainedOrphans: yield* Ref.get(retainedOrphans),
                      targetVersions: yield* Ref.get(targetVersions),
                      warnings: yield* Ref.get(applyWarnings),
                    });
                  })
                ),
                Effect.flatMap((receipt) =>
                  Ref.get(checkoutHead).pipe(
                    Effect.map((head) => ({
                      ...receipt,
                      ...Option.match(head, {
                        onNone: () => ({}),
                        onSome: (sha) => ({ commitSha: sha }),
                      }),
                      profile: input.profile,
                    }))
                  )
                ),
                Effect.flatMap((receipt) =>
                  Ref.get(previousContentGeneration).pipe(
                    Effect.map((previous) => ({
                      ...receipt,
                      ...Option.match(previous, {
                        onNone: () => ({}),
                        onSome: (value) => ({
                          previousContentGeneration: value,
                        }),
                      }),
                    })),
                    Effect.tap((value) =>
                      receipts.saveApply(input.profile, value)
                    )
                  )
                ),
                Effect.provideContext(callApprovalContext(services, approval))
              )
            )
          )
        ),
        checks: Effect.fn("DeployRunner.checks")((receipt) =>
          checks(receipt).pipe(Effect.provideContext(services))
        ),
        plan: Effect.fn("DeployRunner.plan")((input) =>
          plan(input).pipe(Effect.provideContext(services))
        ),
        preflight: Effect.fn("DeployRunner.preflight")((input) =>
          preflight(input).pipe(Effect.provideContext(services))
        ),
        recordWatch: Effect.fn("DeployRunner.recordWatch")((receipt) =>
          receipts.saveWatch(receipt)
        ),
        source,
        watch: Effect.fn("DeployRunner.watch")(() =>
          watchVerdict(baseUrl).pipe(Effect.provideContext(services))
        ),
      });
    })
  ).pipe(
    Layer.provideMerge(ReceiptStore.layer()),
    Layer.provideMerge(
      Layer.mergeAll(
        ProfileStoreLive,
        CredentialsStoreLive,
        Layer.effect(ArtifactStore, Effect.sync(createArtifactStore)),
        layerNonInteractive()
      ).pipe(Layer.provideMerge(AlchemyContextLive))
    )
  );
