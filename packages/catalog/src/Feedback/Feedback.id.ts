import * as Schema from "effect/Schema";

export const FeedbackId = Schema.String.check(
  Schema.isPattern(/^feedback:[0-9a-f]{64}$/u)
).pipe(Schema.brand("Catalog/FeedbackId"));
