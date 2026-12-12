import { Config, Context, Effect, Layer, Option } from "effect";

import { DeployStepError } from "./contracts.js";
import {
  deploymentSession,
  driverRollbackMessage,
} from "./deployment-session.js";
import type { WorkerDeploymentSession } from "./deployment-session.js";
import { profileCredential } from "./local.js";

export class WorkerDeployments extends Context.Service<
  WorkerDeployments,
  {
    readonly forProfile: (
      profile: string
    ) => Effect.Effect<WorkerDeploymentSession, DeployStepError>;
  }
>()("@rat-stack/deploy/worker-deployments/WorkerDeployments") {
  static layer = (entrypoint: string) =>
    Layer.effect(
      WorkerDeployments,
      Effect.gen(function* makeWorkerDeployments() {
        const forProfile = Effect.fn("WorkerDeployments.forProfile")(
          function* forProfile(profile: string) {
            const selectedProfile = yield* Config.String("ALCHEMY_PROFILE");

            if (selectedProfile !== profile) {
              return yield* new DeployStepError({
                keys: ["ALCHEMY_PROFILE"],
                reason: "profile-input-mismatch",
                step: "preflight",
              });
            }

            for (const key of [
              "CLOUDFLARE_API_TOKEN",
              "CLOUDFLARE_API_KEY",
              "CLOUDFLARE_EMAIL",
              "CLOUDFLARE_ACCOUNT_ID",
              "CI",
            ]) {
              const value = yield* Config.String(key).pipe(Config.option);

              if (Option.isSome(value)) {
                return yield* new DeployStepError({
                  keys: [key],
                  reason: "environment-must-not-override-profile",
                  step: "preflight",
                });
              }
            }

            const native = yield* profileCredential(profile, entrypoint).pipe(
              Effect.mapError(
                () =>
                  // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Profile decoding failures can contain credential material before redaction; the operator error must stay opaque.
                  new DeployStepError({
                    keys: [],
                    reason: "profile-credential-unavailable",
                    step: "preflight",
                  })
              )
            );

            return yield* deploymentSession(native, driverRollbackMessage);
          }
        );

        const services =
          yield* Effect.context<
            Effect.Services<ReturnType<typeof forProfile>>
          >();

        return WorkerDeployments.of({
          forProfile: Effect.fnUntraced(function* forProfileOrAbsent(profile) {
            return yield* forProfile(profile).pipe(
              Effect.catchTag(
                "ConfigError",
                () =>
                  new DeployStepError({
                    keys: [],
                    reason: "profile-input-invalid",
                    step: "preflight",
                  })
              ),
              Effect.provideContext(services)
            );
          }),
        });
      })
    );
}
