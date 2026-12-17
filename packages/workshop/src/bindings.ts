import type * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { Effect, Layer } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { WorkshopAssets } from "./workshop-assets.js";
import type { RouteSession } from "./workshop-runtime.js";

export interface WorkshopBindings<Session> {
  readonly generation: string;
  readonly workerAssetsLayer: Layer.Layer<
    WorkshopAssets,
    never,
    Cloudflare.WorkerEnvironment
  >;
  readonly routeSession: RouteSession;
  readonly sessionHeader: string;
  readonly legacySessionFetch: (options: {
    readonly forward: (request: Request) => Effect.Effect<Response>;
    readonly storage: {
      readonly load: Effect.Effect<Session | undefined, never, RuntimeContext>;
      readonly save: (
        stored: Session
      ) => Effect.Effect<void, never, RuntimeContext>;
    };
  }) => Effect.Effect<
    {
      fetch: Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        never,
        HttpServerRequest.HttpServerRequest | RuntimeContext
      >;
    },
    never,
    RuntimeContext
  >;
}
