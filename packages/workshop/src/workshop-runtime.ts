import { toHttpApi } from "@rat-stack/capability/http-api";
import { toRpc } from "@rat-stack/capability/rpc";
import {
  HelpCaller,
  attendeeHelpCapabilities,
  operatorHelpCapabilities,
} from "@rat-stack/core/tokenmaxx-help";
import { workshopCapabilities } from "@rat-stack/core/workshop-directory";
import * as AlchemyHttp from "alchemy/Http";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { workshopDirectoryForGeneration } from "./workshop-directory.js";
import type { WorkshopHelpServices } from "./workshop-help/live.js";
import { lazyWorkshopMcpHandler } from "./workshop-mcp-loader.js";

const attendeeCapabilities = [
  ...workshopCapabilities,
  ...attendeeHelpCapabilities,
] as const;

const api = toHttpApi(
  "TokenmaxxWorkshop",
  [...attendeeCapabilities, ...operatorHelpCapabilities],
  {
    prefix: "/tokenmaxx/api",
    provide: [
      {
        failure: Schema.Never,
        from: (request: HttpServerRequest.HttpServerRequest) =>
          Effect.succeed({
            authorization: Option.map(
              Option.fromUndefinedOr(request.headers.authorization),
              (header) => Redacted.make(header)
            ),
          }),
        tag: HelpCaller,
      },
    ],
  }
);

const rpc = toRpc(attendeeCapabilities);

const lazyWorkshopMcpRoutes = HttpRouter.use(
  Effect.fnUntraced(function* registerWorkshopMcp(router) {
    const fetch = yield* lazyWorkshopMcpHandler;
    yield* router.add("*", "/tokenmaxx/mcp", Effect.flatten(fetch));
  })
);

export const workshopRoutes = Layer.mergeAll(
  HttpApiBuilder.layer(api.api, {
    openapiPath: "/tokenmaxx/openapi.json",
  }).pipe(Layer.provide(api.layer), Layer.provide(AlchemyHttp.Platform)),
  RpcServer.layerHttp({
    group: rpc.group,
    path: "/tokenmaxx/rpc",
    protocol: "http",
  }).pipe(Layer.provide(rpc.layer), Layer.provide(RpcSerialization.layerJson)),
  lazyWorkshopMcpRoutes
);

export interface LegacyMcpRouter {
  readonly forward: (
    session: string,
    request: Request
  ) => Effect.Effect<Response>;
}

export type RouteSession = (
  router: LegacyMcpRouter,
  request: HttpServerRequest.HttpServerRequest
) => Effect.Effect<HttpServerResponse.HttpServerResponse | null>;

export const workshopRoutesFor = (
  routeSession: RouteSession,
  router: LegacyMcpRouter
) =>
  Layer.merge(
    workshopRoutes,
    HttpRouter.middleware(
      (next) =>
        Effect.gen(function* routeWorkshopSession() {
          const request = yield* HttpServerRequest.HttpServerRequest;

          const isMcp =
            new URL(request.url, "https://ratstack.sh").pathname ===
            "/tokenmaxx/mcp";

          if (!isMcp) {
            return yield* next;
          }

          const response = yield* routeSession(router, request);

          return response ?? (yield* next);
        }),
      { global: true }
    )
  );

export const workshopRuntimeFor = <E, R>(
  generation: string,
  routeSession: RouteSession,
  router: LegacyMcpRouter,
  help: Layer.Layer<WorkshopHelpServices, E, R>
) =>
  HttpRouter.toHttpEffect(
    workshopRoutesFor(routeSession, router).pipe(
      Layer.provide(
        Layer.merge(workshopDirectoryForGeneration(generation), help)
      )
    )
  ).pipe(Effect.map((fetch) => ({ fetch })));
