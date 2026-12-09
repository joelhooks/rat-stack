import { Schema } from "effect";

export const SWAG_RECEIPT_MESSAGES = {
  "page-not-found":
    "A cited page isn't on ratstack.sh. Receipts must point at pages an agent can read. Fix: use a route from `search` or `llms.txt`, such as `/lore/the-fence`.",
  "quote-not-found":
    "A receipt quote isn't on its page as served today. Quotes are checked word for word, so we know the page was read. Fix: fetch the page again, copy one sentence exactly, and check `citation` in this error for which one.",
  "spot-check-missing":
    "The receipt skips the page your ticket picked. Every ticket names one page, so an agent must fetch our docs. Fix: read the spot-check page named on `https://ratstack.sh/swag` and cite it.",
  "too-thin":
    "A quote or fit note is mostly markup, links or spaces. We count the words a reader sees, not the characters sent. Fix: copy a quote of at least 20 visible characters and write a `fit` of at least 40, then check `citation` in this error for which one.",
  "pages-repeat":
    "Two citations point at the same page. A receipt shows reading across our docs, not one page twice. Fix: cite at least 2 different pages, one of them the spot-check page named on `https://ratstack.sh/swag`.",
  "fit-reused":
    "That fit note is already on another open request. Receipts say how rat-stack fits this codebase. Fix: rewrite each `fit` about the repo you're in, then fetch a fresh ticket from `https://ratstack.sh/swag`.",
} as const;

export type SwagReceiptReason = keyof typeof SWAG_RECEIPT_MESSAGES;

const receiptReasons = [
  "page-not-found",
  "quote-not-found",
  "spot-check-missing",
  "too-thin",
  "pages-repeat",
  "fit-reused",
] as const satisfies readonly SwagReceiptReason[];

const receiptMessages = [
  SWAG_RECEIPT_MESSAGES["page-not-found"],
  SWAG_RECEIPT_MESSAGES["quote-not-found"],
  SWAG_RECEIPT_MESSAGES["spot-check-missing"],
  SWAG_RECEIPT_MESSAGES["too-thin"],
  SWAG_RECEIPT_MESSAGES["pages-repeat"],
  SWAG_RECEIPT_MESSAGES["fit-reused"],
] as const;

export class SwagReceiptRefused extends Schema.TaggedError<
  SwagReceiptRefused,
  { readonly brand: unique symbol }
>()("SwagReceiptRefused", {
  reason: Schema.Literals(receiptReasons),
  citation: Schema.optionalKey(Schema.Int),
  message: Schema.Literals(receiptMessages),
}) {}

export const swagReceiptRefused = (
  reason: SwagReceiptReason,
  citation?: number
) =>
  citation === undefined
    ? new SwagReceiptRefused({
        reason,
        message: SWAG_RECEIPT_MESSAGES[reason],
      })
    : new SwagReceiptRefused({
        reason,
        citation,
        message: SWAG_RECEIPT_MESSAGES[reason],
      });
