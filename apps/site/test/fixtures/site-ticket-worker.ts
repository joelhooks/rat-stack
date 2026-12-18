import * as Cloudflare from "@alchemy.run/cloudflare";
import { IntakeTicket } from "@rat-stack/core/intake";
import { suggestionTicketSource } from "@rat-stack/core/suggest";
import { swagTicketSource } from "@rat-stack/core/swag";
import { ConfigProvider, Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import { declareInterest } from "../../src/interest-off.js";

export default class SiteTicketWorker extends Cloudflare.Worker<SiteTicketWorker>()(
  "SiteTicketWorker",
  {
    compatibility: { date: "2026-05-28" },
    dev: { port: 0 },
    main: import.meta.url,
  },
  Effect.gen(function* initializeTickets() {
    const { layer } = yield* declareInterest.pipe(
      Effect.provide(
        ConfigProvider.layerAdd(
          ConfigProvider.fromUnknown({
            INTEREST_TOKEN_SECRET: "fixture-secret",
          })
        )
      )
    );

    const tickets = yield* Effect.serviceOption(IntakeTicket).pipe(
      Effect.provide(layer),
      Effect.flatMap(Effect.fromOption),
      Effect.orDie
    );

    return {
      fetch: Effect.gen(function* claimTickets() {
        const results = [];

        for (const source of [suggestionTicketSource, swagTicketSource]) {
          const ticket = yield* tickets.mint(source);

          const verify = (key: string) =>
            tickets.verify(ticket, key, { source }).pipe(
              Effect.match({
                onSuccess: () => "accepted",
                onFailure: (error) => error.reason,
              })
            );

          results.push([
            yield* verify("first"),
            yield* verify("first"),
            yield* verify("different"),
          ]);
        }

        return HttpServerResponse.jsonUnsafe(results);
      }),
    };
  })
) {}
