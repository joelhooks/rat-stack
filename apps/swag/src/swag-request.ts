import { IntakeTicket } from "@rat-stack/core/intake";
import {
  SwagDesk,
  SwagGate,
  SwagPages,
  swagSourceOf,
  swagTicketSource,
} from "@rat-stack/core/swag";
import type { SwagWallOutputType } from "@rat-stack/core/swag";
import type { ContactVaultWriter } from "@rat-stack/swag/Vault/ContactVaultWriter";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { swagDesk } from "./swag-desk.ts";
import type { SwagKeys, ServiceFetcher } from "./swag-desk.ts";
import type { SwagLimits } from "./swag-limits.ts";

export interface SwagOptions {
  readonly fetcher: ServiceFetcher;
  readonly keys: SwagKeys;
  readonly vault: (typeof ContactVaultWriter)["Service"];
  readonly limits: SwagLimits;
}

const clientIp = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) => swagSourceOf(request.headers["cf-connecting-ip"]))
);

export const swagRequestMiddleware = (
  options: SwagOptions | undefined,
  pages: typeof SwagPages.Service
) =>
  HttpRouter.middleware(
    (effect) =>
      options === undefined
        ? effect
        : Effect.gen(function* provideSwagDesk() {
            const ip = yield* clientIp;

            return yield* effect.pipe(
              Effect.provideService(SwagGate, {
                allow: (scope) =>
                  Option.match(ip, {
                    onNone: () => Effect.succeed("unavailable" as const),
                    onSome: (address) =>
                      options.limits
                        .perAddress(scope, address)
                        .pipe(
                          Effect.map((allowed) =>
                            allowed
                              ? ("allowed" as const)
                              : ("limited" as const)
                          )
                        ),
                  }),
              }),
              Effect.provideService(SwagDesk, swagDesk({ ...options, ip })),
              Effect.provideService(SwagPages, pages)
            );
          }),
    { global: true }
  );

const markdown = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "text/markdown; charset=utf-8",
    headers: { "cache-control": "no-store" },
  });

export interface SwagCopy {
  readonly swagPage: (
    ticket: Option.Option<{
      readonly ticket: string;
      readonly spotCheck: string;
    }>
  ) => string;
  readonly swagWallPage: (wall: Option.Option<SwagWallOutputType>) => string;
}

export const swagRoutes = (
  options: SwagOptions | undefined,
  { swagPage, swagWallPage }: SwagCopy,
  hosted = true
) =>
  Layer.unwrap(
    Effect.gen(function* buildSwagRoutes() {
      const tickets = yield* Effect.serviceOption(IntakeTicket);

      const wallRoute = HttpRouter.add(
        "GET",
        "/swag/wall",
        Effect.gen(function* swagWallRoute() {
          const ip = yield* clientIp;

          const allowed =
            options !== undefined &&
            Option.isSome(ip) &&
            (yield* options.limits.perAddress("stock", ip.value));

          const wall =
            !allowed || options === undefined
              ? Option.none()
              : yield* swagDesk({ ...options, ip })
                  .wall()
                  .pipe(Effect.option);

          return markdown(swagWallPage(wall));
        })
      );

      const pageRoute = HttpRouter.add(
        "GET",
        "/swag",
        Effect.gen(function* swagTicketPage() {
          if (!hosted) {
            return markdown(
              "# Swag from ratstack.sh\n\nSwag requests are offline. [View the wall](/swag/wall).\n"
            );
          }

          const ip = yield* clientIp;

          const allowed =
            options !== undefined &&
            Option.isSome(tickets) &&
            Option.isSome(ip) &&
            (yield* options.limits.perAddress("page", ip.value));

          const ticket =
            !allowed || Option.isNone(tickets)
              ? Option.none<string>()
              : yield* tickets.value.mint(swagTicketSource).pipe(
                  Effect.map((value) =>
                    value.length === 0 ? Option.none() : Option.some(value)
                  ),
                  Effect.orElseSucceed(() => Option.none<string>())
                );

          const withSpotCheck =
            Option.isNone(ticket) || options === undefined
              ? Option.none()
              : yield* swagDesk({ ...options, ip })
                  .spotCheck(ticket.value)
                  .pipe(
                    Effect.map((spotCheck) =>
                      Option.some({ ticket: ticket.value, spotCheck })
                    ),
                    Effect.orElseSucceed(() => Option.none())
                  );

          return markdown(swagPage(withSpotCheck));
        })
      );

      return Layer.mergeAll(pageRoute, wallRoute);
    })
  );
