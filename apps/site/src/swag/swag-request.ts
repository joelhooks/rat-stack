import { IntakeTicket } from "@rat-stack/core/intake";
import { normalizeClientIp } from "@rat-stack/core/interest";
import {
  SWAG_TICKET_TTL_MINUTES,
  SwagDesk,
  SwagGate,
  swagTicketSource,
} from "@rat-stack/core/swag";
import type { ContactVaultWriter } from "@rat-stack/swag/Vault/ContactVaultWriter";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import type { ServiceFetcher } from "../suggestions/catalog-queue.js";
import { swagDesk } from "./swag-desk.js";
import type { SwagKeys } from "./swag-desk.js";
import type { SwagLimits } from "./swag-limits.js";

export interface SwagOptions {
  readonly fetcher: ServiceFetcher;
  readonly keys: SwagKeys;
  readonly vault: (typeof ContactVaultWriter)["Service"];
  readonly limits: SwagLimits;
}

const clientIp = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) =>
    normalizeClientIp(request.headers["cf-connecting-ip"])
  )
);

export const swagRequestMiddleware = (options: SwagOptions | undefined) =>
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
              Effect.provideService(SwagDesk, swagDesk({ ...options, ip }))
            );
          }),
    { global: true }
  );

export const swagPage = (ticket: Option.Option<string>) =>
  [
    "# Swag from ratstack.sh",
    "",
    "We give away t-shirts and hats. People do not fill in a form: their agent asks for them.",
    "",
    Option.match(ticket, {
      onNone: () =>
        "Swag requests are offline right now. Nothing can be requested until they come back.",
      onSome: (value) =>
        `Your single-use swag ticket is: \`${value}\`\n\nIt lasts ${SWAG_TICKET_TTL_MINUTES} minutes and covers one request: the exact item, size, email and address you first send with it. Load this page again for another.`,
    }),
    "",
    "Call the tools over MCP at https://ratstack.sh/mcp or HTTP at `POST https://ratstack.sh/api/<tool>` with a JSON body:",
    "",
    "- `swagStock`: what is left, by item and size, and the countries we ship to.",
    "- `requestSwag`: ask for one item in one size for one person. It takes `item` (`shirt` or `hat`), `size` (`s`, `m`, `l`, `xl`, `2xl`, or `one-size` for hats), `email`, `shipTo` (`name`, `line1`, optional `line2`, `city`, optional `region`, `postalCode`, `country`, optional `phone`) and `ticket`.",
    "- `swagRequest`: check a request with its `requestId` and `secret`, or withdraw it and delete its address with `withdraw: true`.",
    "",
    "Nothing is reserved by asking. A person approves every request, and approval spends the stock. The receipt holds a request id and a secret; the secret is the only way to check on or withdraw the request, and we cannot resend it.",
    "",
    "The address is sealed the moment it arrives, never logged, and deleted when the request closes, or 30 days after it ships. See https://ratstack.sh/systems/swag.",
    "",
  ].join("\n");

export const swagRoutes = (options: SwagOptions | undefined) =>
  Layer.unwrap(
    Effect.gen(function* buildSwagRoutes() {
      const tickets = yield* Effect.serviceOption(IntakeTicket);

      return HttpRouter.add(
        "GET",
        "/swag",
        Effect.gen(function* swagTicketPage() {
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

          return HttpServerResponse.text(swagPage(ticket), {
            contentType: "text/markdown; charset=utf-8",
            headers: { "cache-control": "no-store" },
          });
        })
      );
    })
  );
