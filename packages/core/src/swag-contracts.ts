import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import { hasUnsafeReasonCharacter } from "./suggest-contracts.js";
import { SwagAlreadyRequested } from "./swag-already-requested.js";
import { SwagBusy } from "./swag-busy.js";
import { SwagNotShippingThere } from "./swag-not-shipping-there.js";
import { SwagOffline } from "./swag-offline.js";
import { SwagOutOfStock } from "./swag-out-of-stock.js";
import { SwagRequestNotFound } from "./swag-request-not-found.js";
import {
  SWAG_TICKET_TTL_MINUTES,
  SwagTicketRefused,
} from "./swag-ticket-refused.js";

export const SWAG_TICKET_SOURCE = "swag";

export const SWAG_REVIEW =
  "Thanks. A person reviews every request. Keep the secret: it is the only way to check on or withdraw this request, and we cannot resend it.";

export const SwagItem = Schema.Literals(["shirt", "hat"]).annotate({
  description: "The item: a t-shirt or a hat.",
});

export const SwagSize = Schema.Literals([
  "s",
  "m",
  "l",
  "xl",
  "2xl",
  "one-size",
]).annotate({
  description: "Shirts come in s, m, l, xl and 2xl; hats in one-size.",
});

export const sizesOf = {
  shirt: ["s", "m", "l", "xl", "2xl"],
  hat: ["one-size"],
} as const satisfies Record<
  typeof SwagItem.Type,
  readonly (typeof SwagSize.Type)[]
>;

const plainText = Schema.makeFilter((value: string) =>
  hasUnsafeReasonCharacter(value)
    ? "Use plain text, without control or text-direction characters."
    : undefined
);

const notBlank = Schema.makeFilter((value: string) =>
  value.trim().length > 0 ? undefined : "This field cannot be blank."
);

const contactText = (maxLength: number, description: string) =>
  Schema.RedactedFromValue(
    Schema.String.annotate({ description }).check(
      Schema.isMaxLength(maxLength),
      notBlank,
      plainText
    )
  );

const oneEmailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export const SwagEmail = Schema.RedactedFromValue(
  Schema.String.annotate({
    description:
      "The person's email. It is sealed with the address and only used to stop duplicate requests.",
  }).check(
    Schema.isMaxLength(254),
    Schema.makeFilter((value: string) =>
      oneEmailAddress.test(value) ? undefined : "Give one email address."
    )
  )
);

export const SwagCountry = Schema.String.check(
  Schema.isPattern(/^[A-Z]{2}$/u)
).annotate({
  description: "An ISO 3166-1 alpha-2 country code, such as US.",
});

export const SwagShipTo = Schema.Struct({
  name: contactText(100, "The recipient's name."),
  line1: contactText(200, "The first address line."),
  line2: Schema.optionalKey(contactText(200, "A second address line.")),
  city: contactText(100, "The city or town."),
  region: Schema.optionalKey(
    contactText(100, "The state, province or region.")
  ),
  postalCode: contactText(20, "The postal or ZIP code."),
  country: SwagCountry,
  phone: Schema.optionalKey(
    contactText(40, "A phone number for the carrier, if one is needed.")
  ),
}).annotate({
  description:
    "Where to send it. Sealed on arrival, never logged, and deleted when the request closes.",
});

export const SwagTicket = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
).annotate({
  description: `A single-use swag ticket from https://ratstack.sh/swag. It covers one request and expires ${SWAG_TICKET_TTL_MINUTES} minutes after it is issued.`,
});

export const SwagRequestId = Schema.String.check(
  Schema.isPattern(/^swag_[0-9a-f]{32}$/u)
).annotate({ description: "The request id from the receipt." });

export const SwagSecret = Schema.RedactedFromValue(
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
    description: "The secret from the receipt.",
  })
);

export const SwagStatus = Schema.Literals([
  "pending",
  "approved",
  "shipped",
  "declined",
  "expired",
  "withdrawn",
  "cancelled",
]);

export const SwagStockOutput = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ item: SwagItem, size: SwagSize, left: Schema.Int })
  ),
  shipsTo: Schema.Array(Schema.String),
});

export const RequestSwagInput = Schema.Struct({
  item: SwagItem,
  size: SwagSize,
  email: SwagEmail,
  shipTo: SwagShipTo,
  ticket: SwagTicket,
}).check(
  Schema.makeFilter((input) =>
    sizesOf[input.item].some((size) => size === input.size)
      ? undefined
      : "Shirts come in s, m, l, xl and 2xl; hats only in one-size."
  )
);

export const SwagReceipt = Schema.Struct({
  requestId: Schema.String,
  secret: Schema.String,
  status: Schema.Literal("pending"),
  message: Schema.Literal(SWAG_REVIEW),
});

export const SwagRequestInput = Schema.Struct({
  requestId: SwagRequestId,
  secret: SwagSecret,
  withdraw: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Set to true to withdraw the request and delete its address at once.",
    })
  ),
});

export const SwagRequestOutput = Schema.Struct({
  requestId: Schema.String,
  item: SwagItem,
  size: SwagSize,
  status: SwagStatus,
  addressKept: Schema.Boolean,
});

export const swagStockContract = defineContract("swagStock", {
  guide: { example: {} },
  annotations: { openWorld: true, readOnly: true, title: "Swag stock" },
  description:
    "Swag left by item and size, and where it ships. Read https://ratstack.sh/swag before asking for anything.",
  failure: SwagOffline,
  input: Schema.Struct({}),
  output: SwagStockOutput,
});

export const requestSwagContract = defineContract("requestSwag", {
  guide: {
    example: {
      item: "hat",
      size: "one-size",
      email: "ada@example.com",
      shipTo: {
        name: "Ada",
        line1: "1 Main St",
        city: "Portland",
        postalCode: "97201",
        country: "US",
      },
      ticket: "<ticket>",
    },
  },
  annotations: { openWorld: true, readOnly: false, title: "Request swag" },
  description:
    "Ask for one shirt or hat for one person. Get a single-use ticket from https://ratstack.sh/swag first. Nothing is reserved: a person approves each request, and approval spends the stock. The address is sealed on arrival and deleted when the request closes. The receipt holds a request id and a secret; keep both.",
  failure: Schema.Union([
    SwagOffline,
    SwagBusy,
    SwagTicketRefused,
    SwagOutOfStock,
    SwagNotShippingThere,
    SwagAlreadyRequested,
  ]),
  input: RequestSwagInput,
  output: SwagReceipt,
});

export const swagRequestContract = defineContract("swagRequest", {
  guide: {
    example: {
      requestId: "swag_0123456789abcdef0123456789abcdef",
      secret:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
  },
  annotations: {
    openWorld: true,
    readOnly: false,
    title: "Check or withdraw a swag request",
  },
  description:
    "Check a swag request by id and secret. With withdraw set to true, withdraw it and delete its address at once; a shipped request stays shipped and only its address goes.",
  failure: Schema.Union([SwagOffline, SwagBusy, SwagRequestNotFound]),
  input: SwagRequestInput,
  output: SwagRequestOutput,
});

export const swagContracts = [
  swagStockContract,
  requestSwagContract,
  swagRequestContract,
] as const;

export type RequestSwagInputType = typeof RequestSwagInput.Type;

export type SwagRequestOutputType = typeof SwagRequestOutput.Type;

export type SwagStockOutputType = typeof SwagStockOutput.Type;
