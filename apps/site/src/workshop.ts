import {
  inspectMcpRequest,
  legacySessionOf,
  MODERN_MCP_VERSION,
  routeLegacyMcp,
  LEGACY_SESSION_HEADER,
  legacySessionFetch,
} from "@rat-stack/capability/legacy-mcp";
import type { StoredSession } from "@rat-stack/capability/legacy-mcp";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import {
  workshopAssets,
  WorkshopAssets,
  workshopRoutesFor as routesFor,
} from "@rat-stack/workshop";
import type { RouteSession, LegacyMcpRouter } from "@rat-stack/workshop";
import { defineWorkshop } from "@rat-stack/workshop/cloudflare";
import { Effect, Layer } from "effect";

import { contentAssetsForBuild } from "./asset-deployment.js";
import { staticAssetGeneration } from "./bundled-content.generated.js";
import { privateObservability } from "./observability.js";
import { StaticAssets } from "./static-assets.js";
import { workerAssetsLayer } from "./worker-content.js";

export {
  HelpFileOutcome,
  HelpListQuery,
  HelpLookup,
  HelpPage,
  NewHelpReport,
  helpDeskLayer,
  helpGuideForGeneration,
  readSetupHelpSettings,
  SetupHelpAccess,
  SetupHelpGuide,
  unconfiguredHelp,
  workshopAssets,
  WorkshopAssets,
  WorkshopDirectory,
  workshopDirectoryForGeneration,
  workshopMcpForward,
  workshopRoutes,
} from "@rat-stack/workshop";

export { defineHelpDesk } from "@rat-stack/workshop/cloudflare";

const routeSession: RouteSession = Effect.fnUntraced(
  function* routeSession(router, request) {
    const modernMcp =
      request.headers["mcp-protocol-version"] === MODERN_MCP_VERSION;

    const routing = {
      envelope:
        !modernMcp && request.method === "POST"
          ? yield* inspectMcpRequest(request)
          : null,
      isMcp: true,
      modernMcp,
    };

    const session = yield* legacySessionOf(request, routing).pipe(
      Effect.provide(webCryptoLayer)
    );

    return session === null
      ? null
      : yield* routeLegacyMcp(router, request, session, routing);
  }
);

export const workshopRoutesFor = (router: LegacyMcpRouter) =>
  routesFor(routeSession, router);

const assets = contentAssetsForBuild(
  new URL("../dist/content", import.meta.url).pathname,
  staticAssetGeneration,
  workshopAssets
).pipe(Effect.orDie);

const { Workshop, workshopWorkerInit } = defineWorkshop<
  StoredSession,
  Effect.Services<typeof assets>
>({
  assets,
  generation: staticAssetGeneration,
  legacySessionFetch,
  main: import.meta.url,
  observability: privateObservability,
  routeSession,
  sessionHeader: LEGACY_SESSION_HEADER,
  workerAssetsLayer: Layer.effect(WorkshopAssets, StaticAssets).pipe(
    Layer.provide(workerAssetsLayer)
  ),
});

export { Workshop as default, workshopWorkerInit };
