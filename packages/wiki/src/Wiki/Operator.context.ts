import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export const WikiSitePolicy = Schema.Struct({
  origin: Schema.String.check(
    Schema.isPattern(/^https:\/\/[a-z0-9.-]+(?::\d+)?$/u)
  ),
  publicRoutes: Schema.Array(Schema.NonEmptyString),
  publicSourcePrefixes: Schema.Array(Schema.NonEmptyString),
  knownRoutes: Schema.Array(Schema.NonEmptyString),
  glossaryPath: Schema.optionalKey(Schema.NonEmptyString),
});

export class Operator extends Domain.RequestContext<Operator>()(
  "Wiki/Operator",
  Schema.Struct({
    authenticated: Schema.Literal(true),
    sites: Schema.Record(Schema.String, WikiSitePolicy),
  })
) {}
