import type {
  IntakeAdapter,
  IntakeSettings,
  IntakeTicketSettings,
} from "@rat-stack/core/intake";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { hmacIntakeTicketLayer } from "./hmac-tickets.js";
import { doIntakeVault } from "./intake-vault.js";
import { jevAbuseScoreLayer } from "./jev-abuse-score.js";
import { mirroredIntakeEventsLayer } from "./mirrored-intake-events.js";
import { unsealApplication } from "./read-application.js";
import { sealedIntakeEventsLayer } from "./sealed-intake-events.js";
import { doTicketBindings } from "./ticket-bindings.js";

const ticketLayer = ({ tickets, tokenSecret }: IntakeTicketSettings) =>
  hmacIntakeTicketLayer(tokenSecret).pipe(
    Layer.provide(doTicketBindings(tickets))
  );

const eventsLayer = ({ events, vault }: IntakeSettings) => {
  const sealed = sealedIntakeEventsLayer.pipe(
    Layer.provide(doIntakeVault(vault))
  );

  return events === undefined
    ? sealed
    : mirroredIntakeEventsLayer(sealed, events);
};

export const liveIntakeAdapter: IntakeAdapter = {
  intake: (settings) =>
    Layer.mergeAll(
      ticketLayer(settings),
      eventsLayer(settings),
      jevAbuseScoreLayer({ apiKey: settings.typesafeApiKey }).pipe(
        Layer.orDie,
        Layer.provide(FetchHttpClient.layer)
      )
    ),
  tickets: ticketLayer,
  unseal: unsealApplication,
};
