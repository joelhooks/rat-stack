import { Schema } from "effect";

export class PrerenderWorkerFailed extends Schema.TaggedError<
  PrerenderWorkerFailed,
  { readonly brand: unique symbol }
>()("PrerenderWorkerFailed", {
  cause: Schema.Defect(),
  route: Schema.optionalKey(Schema.String),
  step: Schema.Literals(["import", "fetch", "read"]),
}) {}
