import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { privateObservability } from "@rat-stack/core/observability-off";
import { Swag, SwagHandlers } from "@rat-stack/swag/Swag.model";
import { SwagIntakeApi } from "@rat-stack/swag/SwagIntakeApi.api";
import { SwagOperatorApi } from "@rat-stack/swag/SwagOperatorApi.api";
import {
  SwagVaultReaderD1,
  SwagWallStoreD1,
} from "@rat-stack/swag/Vault/SwagVaultD1";
import { WallWriterLive } from "@rat-stack/swag/Wall/WallWriter.layer";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { routeSwag } from "./SwagRoutes.ts";
import {
  SWAG_INTAKE_TOKEN,
  SWAG_OPERATOR_TOKEN,
  SwagTokensLive,
} from "./SwagTokens.ts";

const SwagLive = Layer.mergeAll(SwagTokensLive, WallWriterLive).pipe(
  Layer.provideMerge(Swag.layer(SwagHandlers)),
  Layer.provideMerge(Layer.mergeAll(SwagVaultReaderD1, SwagWallStoreD1)),
  Layer.provide(DomainCloudflare.layerDurableObjects())
);

const secretEnv = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Effect.map(
      Option.match({
        onNone: () => ({}),
        onSome: (value) => ({ [name]: value }),
      })
    )
  );

export default class SwagWorker extends Cloudflare.Worker<SwagWorker>()(
  "SwagWorker",
  Effect.gen(function* swagWorkerProps() {
    return {
      env: {
        ...(yield* secretEnv(SWAG_INTAKE_TOKEN)),
        ...(yield* secretEnv(SWAG_OPERATOR_TOKEN)),
      },
      main: import.meta.url,
      observability: privateObservability,
    };
  }),
  Effect.gen(function* hostSwag() {
    const intake = yield* SwagIntakeApi;
    const operator = yield* SwagOperatorApi;

    const intakeToken = yield* Config.option(
      Config.Redacted(SWAG_INTAKE_TOKEN)
    );

    const operatorToken = yield* Config.option(
      Config.Redacted(SWAG_OPERATOR_TOKEN)
    );

    return {
      fetch: routeSwag({
        intake: intake.fetch,
        operator: operator.fetch,
        intakeToken,
        operatorToken,
      }),
    };
  }).pipe(Effect.provide(SwagLive))
) {}
