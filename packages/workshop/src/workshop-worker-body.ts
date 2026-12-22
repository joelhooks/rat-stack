import { Effect } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import type { WorkshopBindings } from "./bindings.js";
import { defineLegacyMcp } from "./workshop-durable-object.js";
import { readSetupHelpSettings } from "./workshop-help/capabilities.js";
import { HELP_DESK_INSTANCE } from "./workshop-help/desk.js";
import { WorkshopHelpDesk } from "./workshop-help/help-desk-durable-object.js";
import { workshopHelpLayer } from "./workshop-help/live.js";
import { workshopRuntimeFor } from "./workshop-runtime.js";

export const workshopInitFor = <Session>(
  bindings: WorkshopBindings<Session>
) => {
  const WorkshopLegacyMcp = defineLegacyMcp(bindings);

  const { generation, workerAssetsLayer, routeSession, sessionHeader } =
    bindings;

  return Effect.gen(function* initWorkshopWorker() {
    const sessions = yield* WorkshopLegacyMcp;
    const desks = yield* WorkshopHelpDesk;
    const access = yield* readSetupHelpSettings;

    const help = workshopHelpLayer(
      () => desks.getByName(HELP_DESK_INSTANCE),
      access,
      generation
    );

    return yield* workshopRuntimeFor(
      generation,
      routeSession,
      {
        forward: (session, request) => {
          const headers = new Headers(request.headers);
          headers.set(sessionHeader, session);

          return sessions
            .getByName(session)
            .fetch(HttpServerRequest.fromWeb(new Request(request, { headers })))
            .pipe(Effect.map(HttpServerResponse.toWeb), Effect.orDie);
        },
      },
      help
    );
  }).pipe(Effect.provide(workerAssetsLayer), Effect.orDie);
};
