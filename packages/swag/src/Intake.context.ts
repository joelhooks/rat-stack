import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Intake extends Domain.RequestContext<Intake>()(
  "Swag/Intake",
  Schema.Struct({ authenticated: Schema.Literal(true) })
) {}
