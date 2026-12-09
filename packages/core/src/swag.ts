import { implement } from "@rat-stack/capability/implement";
import { Context, Effect, Option, Predicate, Redacted, Schema } from "effect";

import { IntakeTicket, TicketSourceSchema } from "./intake-ticket.js";
import type { SwagAlreadyRequested } from "./swag-already-requested.js";
import { swagBusy } from "./swag-busy.js";
import type { SwagBusy } from "./swag-busy.js";
import {
  requestSwagContract,
  SWAG_REVIEW,
  SWAG_TICKET_SOURCE,
  swagRequestContract,
  swagStockContract,
} from "./swag-contracts.js";
import type {
  RequestSwagInputType,
  SwagRequestOutputType,
  SwagStockOutputType,
} from "./swag-contracts.js";
import { addressHintKey, personEmail } from "./swag-normalize.js";
import type { SwagNotShippingThere } from "./swag-not-shipping-there.js";
import { swagOffline } from "./swag-offline.js";
import type { SwagOffline } from "./swag-offline.js";
import type { SwagOutOfStock } from "./swag-out-of-stock.js";
import type { SwagRequestNotFound } from "./swag-request-not-found.js";
import type { SwagTicketRefused } from "./swag-ticket-refused.js";
import {
  SWAG_TICKET_TTL_MINUTES,
  swagTicketRefused,
} from "./swag-ticket-refused.js";

export {
  RequestSwagInput,
  requestSwagContract,
  SWAG_REVIEW,
  SWAG_TICKET_SOURCE,
  SwagCountry,
  swagContracts,
  SwagEmail,
  SwagItem,
  SwagReceipt,
  SwagRequestId,
  SwagRequestInput,
  SwagRequestOutput,
  swagRequestContract,
  SwagSecret,
  SwagShipTo,
  SwagSize,
  SwagStatus,
  SwagStockOutput,
  swagStockContract,
  SwagTicket,
  sizesOf,
} from "./swag-contracts.js";

export type {
  RequestSwagInputType,
  SwagRequestOutputType,
  SwagStockOutputType,
} from "./swag-contracts.js";

export {
  SWAG_ALREADY_REQUESTED,
  SwagAlreadyRequested,
  swagAlreadyRequested,
} from "./swag-already-requested.js";

export { SWAG_BUSY, SwagBusy, swagBusy } from "./swag-busy.js";

export {
  SWAG_NOT_SHIPPING_THERE,
  SwagNotShippingThere,
  swagNotShippingThere,
} from "./swag-not-shipping-there.js";

export { SWAG_OFFLINE, SwagOffline, swagOffline } from "./swag-offline.js";

export {
  SWAG_OUT_OF_STOCK,
  SwagOutOfStock,
  swagOutOfStock,
} from "./swag-out-of-stock.js";

export {
  SWAG_REQUEST_NOT_FOUND,
  SwagRequestNotFound,
  swagRequestNotFound,
} from "./swag-request-not-found.js";

export {
  SWAG_TICKET_REFUSED,
  SWAG_TICKET_TTL_MINUTES,
  SwagTicketRefused,
  swagTicketRefused,
} from "./swag-ticket-refused.js";

export { addressHintKey, personEmail, swagSourceOf } from "./swag-normalize.js";

export const SWAG_TICKET_TTL_MILLIS = SWAG_TICKET_TTL_MINUTES * 60 * 1000;

export const swagTicketSource =
  Schema.decodeSync(TicketSourceSchema)(SWAG_TICKET_SOURCE);

export interface SwagContactFields {
  readonly email: Redacted.Redacted;
  readonly name: Redacted.Redacted;
  readonly line1: Redacted.Redacted;
  readonly line2: Redacted.Redacted | undefined;
  readonly city: Redacted.Redacted;
  readonly region: Redacted.Redacted | undefined;
  readonly postalCode: Redacted.Redacted;
  readonly country: string;
  readonly phone: Redacted.Redacted | undefined;
}

export interface PreparedSwagRequest {
  readonly ticket: string;
  readonly item: RequestSwagInputType["item"];
  readonly size: RequestSwagInputType["size"];
  readonly country: string;
  readonly person: Redacted.Redacted;
  readonly addressHint: Redacted.Redacted;
  readonly contact: SwagContactFields;
}

export type SwagSubmitFailure =
  | SwagOffline
  | SwagBusy
  | SwagOutOfStock
  | SwagNotShippingThere
  | SwagAlreadyRequested
  | SwagTicketRefused;

export const SwagDesk = Context.Reference<{
  readonly available: boolean;
  readonly stock: () => Effect.Effect<SwagStockOutputType, SwagOffline>;
  readonly bindingOf: (
    request: PreparedSwagRequest
  ) => Effect.Effect<string, SwagOffline>;
  readonly submit: (
    request: PreparedSwagRequest
  ) => Effect.Effect<
    { readonly requestId: string; readonly secret: string },
    SwagSubmitFailure
  >;
  readonly status: (lookup: {
    readonly requestId: string;
    readonly secret: Redacted.Redacted;
    readonly withdraw: boolean;
  }) => Effect.Effect<SwagRequestOutputType, SwagOffline | SwagRequestNotFound>;
}>("@rat-stack/core/SwagDesk", {
  defaultValue: () => ({
    available: false,
    stock: () => Effect.fail(swagOffline()),
    bindingOf: () => Effect.fail(swagOffline()),
    submit: () => Effect.fail(swagOffline()),
    status: () => Effect.fail(swagOffline()),
  }),
});

export const SwagGate = Context.Reference<{
  readonly allow: (
    scope: "stock" | "request" | "status"
  ) => Effect.Effect<"allowed" | "limited" | "unavailable">;
}>("@rat-stack/core/SwagGate", {
  defaultValue: () => ({
    allow: () => Effect.succeed("unavailable"),
  }),
});

const reveal = (value: Redacted.Redacted | undefined) =>
  value === undefined ? undefined : Redacted.value(value);

export const prepareSwagRequest = (
  input: RequestSwagInputType
): PreparedSwagRequest => {
  const { shipTo } = input;

  return {
    ticket: input.ticket,
    item: input.item,
    size: input.size,
    country: shipTo.country,
    person: Redacted.make(personEmail(Redacted.value(input.email))),
    addressHint: Redacted.make(
      addressHintKey({
        line1: Redacted.value(shipTo.line1),
        line2: reveal(shipTo.line2),
        city: Redacted.value(shipTo.city),
        postalCode: Redacted.value(shipTo.postalCode),
        country: shipTo.country,
      })
    ),
    contact: {
      email: input.email,
      name: shipTo.name,
      line1: shipTo.line1,
      line2: shipTo.line2,
      city: shipTo.city,
      region: shipTo.region,
      postalCode: shipTo.postalCode,
      country: shipTo.country,
      phone: shipTo.phone,
    },
  };
};

const refusalLogged = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((refusal) =>
      Effect.logWarning("swag refusal", {
        rule:
          Predicate.hasProperty(refusal, "_tag") &&
          Predicate.isString(refusal._tag)
            ? refusal._tag
            : "unknown",
      })
    ),
    Effect.catchDefect(() => Effect.fail(swagOffline()))
  );

const verdictFailure = (verdict: "limited" | "unavailable") =>
  verdict === "limited" ? swagBusy() : swagOffline();

const passGate = (scope: "stock" | "request" | "status") =>
  Effect.flatMap(Effect.service(SwagGate), (gate) => gate.allow(scope)).pipe(
    Effect.flatMap((verdict) =>
      verdict === "allowed" ? Effect.void : Effect.fail(verdictFailure(verdict))
    )
  );

export const swagStock = implement(swagStockContract, () =>
  refusalLogged(
    Effect.gen(function* readSwagStock() {
      const desk = yield* SwagDesk;

      const tickets = yield* Effect.serviceOption(IntakeTicket);

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("stock").pipe(Effect.mapError(() => swagOffline()));

      return yield* desk.stock();
    })
  )
);

export const requestSwag = implement(requestSwagContract, (input) =>
  refusalLogged(
    Effect.gen(function* requestSwagForPerson() {
      const tickets = yield* Effect.serviceOption(IntakeTicket);
      const desk = yield* SwagDesk;

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("request");

      const prepared = prepareSwagRequest(input);

      yield* tickets.value
        .verify(input.ticket, yield* desk.bindingOf(prepared), {
          maxAgeMillis: SWAG_TICKET_TTL_MILLIS,
          source: swagTicketSource,
        })
        .pipe(
          Effect.tapError((refusal) =>
            Effect.logWarning("swag ticket refused", {
              reason: refusal.reason,
            })
          ),
          Effect.mapError(swagTicketRefused)
        );

      const receipt = yield* desk.submit(prepared);

      return {
        requestId: receipt.requestId,
        secret: receipt.secret,
        status: "pending" as const,
        message: SWAG_REVIEW,
      };
    })
  )
);

export const swagRequest = implement(swagRequestContract, (input) =>
  refusalLogged(
    Effect.gen(function* lookUpSwagRequest() {
      const desk = yield* SwagDesk;

      const tickets = yield* Effect.serviceOption(IntakeTicket);

      if (Option.isNone(tickets) || !desk.available) {
        return yield* swagOffline();
      }

      yield* passGate("status");

      return yield* desk.status({
        requestId: input.requestId,
        secret: input.secret,
        withdraw: input.withdraw ?? false,
      });
    })
  )
);

export const swagReadCapabilities = [swagStock] as const;

export const swagWriteCapabilities = [requestSwag, swagRequest] as const;

export const swagCapabilities = [
  ...swagReadCapabilities,
  ...swagWriteCapabilities,
] as const;
