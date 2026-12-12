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

export interface WorkerDeploymentSession {
  readonly current: (
    worker: string
  ) => Effect.Effect<Option.Option<string>, DeployStepError>;
  readonly restore: (
    worker: string,
    version: string
  ) => Effect.Effect<void, DeployStepError>;
}

export const deploymentSession = Effect.fn("deploymentSession")(
  function* deploymentSession(native: ProfileCredential, annotation: string) {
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
        Effect.timeout(30_000),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Credential-bearing provider failures can retain request headers before redaction; the operator error must stay opaque.
            new DeployStepError({
              keys: [],
              reason: "worker-deployment-read-refused",
              step: "checks",
            })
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
        Effect.timeout(30_000),
        Effect.mapError(
          () =>
            // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Credential-bearing provider failures can retain request headers before redaction; the operator error must stay opaque.
            new DeployStepError({
              keys: [],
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

    return {
      current: (worker: string) =>
        list(worker).pipe(
          Effect.map((response) => {
            const live = response.deployments.toSorted((left, right) =>
              right.createdOn.localeCompare(left.createdOn)
            )[0]?.versions;

            const [version] = live ?? [];

            return live?.length === 1 &&
              version?.percentage === 100 &&
              version.versionId !== undefined
              ? Option.some(version.versionId)
              : Option.none<string>();
          }),
          Effect.provideContext(services)
        ),
      restore: (worker: string, version: string) =>
        restore(worker, version).pipe(Effect.provideContext(services)),
    } satisfies WorkerDeploymentSession;
  }
);
