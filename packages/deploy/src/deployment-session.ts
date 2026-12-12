import {
  apiKeyCredentials,
  apiTokenCredentials,
  Credentials,
  oauthCredentials,
} from "@distilled.cloud/cloudflare/Credentials";
import * as Workers from "@distilled.cloud/cloudflare/workers";
import { Effect, Match, Option, Redacted, Schema } from "effect";

import { DeployStepError } from "./contracts.js";

export const NativeCredentialSchema = Schema.Union([
  Schema.Struct({
    accountId: Schema.String,
    apiToken: Schema.Redacted(Schema.String),
    type: Schema.Literal("apiToken"),
  }),
  Schema.Struct({
    accountId: Schema.String,
    apiKey: Schema.Redacted(Schema.String),
    email: Schema.Redacted(Schema.String),
    type: Schema.Literal("apiKey"),
  }),
  Schema.Struct({
    accessToken: Schema.Redacted(Schema.String),
    accountId: Schema.String,
    type: Schema.Literal("oauth"),
  }),
]);

type NativeCredential = typeof NativeCredentialSchema.Type;

export type ProfileCredential = NativeCredential extends infer Credential
  ? Credential extends NativeCredential
    ? Omit<Credential, "accountId"> & {
        readonly accountId: Redacted.Redacted;
      }
    : never
  : never;

export const driverRollbackMessage = "approved driver rollback";

export const driverRedeployMessage =
  "approved driver redeploy of the state version";

export interface DeployedVersion {
  readonly percentage: number;
  readonly versionId: string;
}

export interface WorkerDeployment {
  readonly createdAtMicros: number;
  readonly message: string | undefined;
  readonly triggeredBy: string | undefined;
  readonly versions: readonly DeployedVersion[];
}

export type LiveDeployment =
  | { readonly kind: "none" }
  | { readonly kind: "split" }
  | {
      readonly deployment: WorkerDeployment;
      readonly kind: "single";
      readonly versionId: string;
    };

const wireInstant =
  /^(?<second>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(?<fraction>\d{1,9}))?Z$/u;

export const instantMicros = (value: string): Option.Option<number> => {
  const groups = wireInstant.exec(value)?.groups;
  const seconds = Date.parse(`${groups?.second ?? ""}Z`);

  if (groups === undefined || Number.isNaN(seconds)) {
    return Option.none();
  }

  const fraction = Number((groups.fraction ?? "").padEnd(6, "0").slice(0, 6));

  return Option.some(seconds * 1000 + fraction);
};

const WireInstant = Schema.String.check(
  Schema.makeFilter((value) => Option.isSome(instantMicros(value)), {
    expected: "an ISO-8601 UTC instant",
  })
);

export const newestFirst = (
  deployments: readonly WorkerDeployment[]
): readonly WorkerDeployment[] =>
  deployments.toSorted(
    (left, right) => right.createdAtMicros - left.createdAtMicros
  );

export const liveDeployment = (
  history: readonly WorkerDeployment[]
): LiveDeployment => {
  const [newest] = newestFirst(history);

  if (newest === undefined) {
    return { kind: "none" };
  }

  const [version] = newest.versions;

  return newest.versions.length === 1 &&
    version !== undefined &&
    version.percentage === 100
    ? { deployment: newest, kind: "single", versionId: version.versionId }
    : { kind: "split" };
};

export interface WorkerDeploymentSession {
  readonly current: (
    worker: string
  ) => Effect.Effect<Option.Option<string>, DeployStepError>;
  readonly history: (
    worker: string
  ) => Effect.Effect<readonly WorkerDeployment[], DeployStepError>;
  readonly restore: (
    worker: string,
    version: string
  ) => Effect.Effect<void, DeployStepError>;
}

export const deploymentSessionTimeoutMs = 30_000;

const DeploymentList = Schema.Struct({
  deployments: Schema.Array(
    Schema.Struct({
      annotations: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            workersMessage: Schema.optional(Schema.NullOr(Schema.String)),
            workersTriggeredBy: Schema.optional(Schema.NullOr(Schema.String)),
          })
        )
      ),
      createdOn: WireInstant,
      versions: Schema.Array(
        Schema.Struct({
          percentage: Schema.Finite,
          versionId: Schema.NonEmptyString,
        })
      ),
    })
  ),
});

const decodeDeploymentList = Schema.decodeUnknownEffect(DeploymentList);

export const deploymentSession = Effect.fn("deploymentSession")(
  function* deploymentSession(
    native: ProfileCredential,
    annotation: string,
    timeoutMs: number = deploymentSessionTimeoutMs
  ) {
    const credential = Match.value(native).pipe(
      Match.when({ type: "apiKey" }, (value) =>
        apiKeyCredentials({
          apiKey: value.apiKey,
          email: Redacted.value(value.email),
        })
      ),
      Match.when({ type: "apiToken" }, (value) =>
        apiTokenCredentials({
          apiToken: value.apiToken,
        })
      ),
      Match.when({ type: "oauth" }, (value) =>
        oauthCredentials({
          accessToken: value.accessToken,
        })
      ),
      Match.exhaustive
    );

    const accountId = Redacted.value(native.accountId);

    const list = (scriptName: string) =>
      Workers.listScriptDeployments({ accountId, scriptName }).pipe(
        Effect.provideService(Credentials, Effect.succeed(credential)),
        Effect.timeout(timeoutMs),
        Effect.flatMap(decodeDeploymentList),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Credential-bearing provider failures can retain request headers before redaction; the operator error must stay opaque.
            new DeployStepError({
              keys: [scriptName],
              reason: "worker-deployment-read-refused",
              step: "checks",
            })
        ),
        Effect.map((response) =>
          newestFirst(
            response.deployments.map((deployment) => ({
              createdAtMicros: Option.getOrElse(
                instantMicros(deployment.createdOn),
                () => 0
              ),
              message: deployment.annotations?.workersMessage ?? undefined,
              triggeredBy:
                deployment.annotations?.workersTriggeredBy ?? undefined,
              versions: deployment.versions.map((version) => ({
                percentage: version.percentage,
                versionId: version.versionId,
              })),
            }))
          )
        )
      );

    const restore = (scriptName: string, versionId: string) =>
      Workers.createScriptDeployment({
        accountId,
        annotations: { workersMessage: annotation },
        scriptName,
        strategy: "percentage",
        versions: [{ percentage: 100, versionId }],
      }).pipe(
        Effect.provideService(Credentials, Effect.succeed(credential)),
        Effect.timeout(timeoutMs),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Credential-bearing provider failures can retain request headers before redaction; the operator error must stay opaque.
            new DeployStepError({
              keys: [scriptName],
              reason: "worker-rollback-refused",
              step: "apply",
            })
        ),
        Effect.asVoid
      );

    const services =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof list> | ReturnType<typeof restore>>
      >();

    const history = (worker: string) =>
      list(worker).pipe(Effect.provideContext(services));

    return {
      current: (worker: string) =>
        history(worker).pipe(
          Effect.map((deployments) => {
            const live = liveDeployment(deployments);

            return live.kind === "single"
              ? Option.some(live.versionId)
              : Option.none<string>();
          })
        ),
      history,
      restore: (worker: string, version: string) =>
        restore(worker, version).pipe(Effect.provideContext(services)),
    } satisfies WorkerDeploymentSession;
  }
);
