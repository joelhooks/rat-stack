import { Schema } from "effect";

export const SUGGESTION_TICKET_TTL_MINUTES = 30;

export const SUGGESTION_TICKET_REFUSED = `Suggestion ticket was refused. A ticket is single-use, lasts ${SUGGESTION_TICKET_TTL_MINUTES} minutes and only works for suggestions. Fix: fetch a fresh ticket from \`https://ratstack.sh/suggest\` and retry.`;

export class SuggestionTicketRefused extends Schema.TaggedError<
  SuggestionTicketRefused,
  { readonly brand: unique symbol }
>()("SuggestionTicketRefused", {
  message: Schema.Literal(SUGGESTION_TICKET_REFUSED),
}) {}
