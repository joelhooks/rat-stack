import { Schema } from "effect";

export const SWAG_TICKET_TTL_MINUTES = 30;

export const SWAG_TICKET_REFUSED = `Swag ticket was refused. A ticket is single-use, lasts ${SWAG_TICKET_TTL_MINUTES} minutes, covers one exact request and only works for swag. Fix: fetch a fresh ticket from \`https://ratstack.sh/swag\` and send the request again.`;

export class SwagTicketRefused extends Schema.TaggedError<
  SwagTicketRefused,
  { readonly brand: unique symbol }
>()("SwagTicketRefused", { message: Schema.Literal(SWAG_TICKET_REFUSED) }) {}

export const swagTicketRefused = () =>
  new SwagTicketRefused({ message: SWAG_TICKET_REFUSED });
