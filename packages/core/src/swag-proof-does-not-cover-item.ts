import { Schema } from "effect";

export const SWAG_PROOF_DOES_NOT_COVER_ITEM =
  'A sin earns a hat; a shirt takes a killed mutant. That keeps the shirt for real tests. Fix: send `proof.kind: "mutant"` or ask for `item: "hat"`.';

export class SwagProofDoesNotCoverItem extends Schema.TaggedError<
  SwagProofDoesNotCoverItem,
  { readonly brand: unique symbol }
>()("SwagProofDoesNotCoverItem", {
  message: Schema.Literal(SWAG_PROOF_DOES_NOT_COVER_ITEM),
}) {}

export const swagProofDoesNotCoverItem = () =>
  new SwagProofDoesNotCoverItem({ message: SWAG_PROOF_DOES_NOT_COVER_ITEM });
