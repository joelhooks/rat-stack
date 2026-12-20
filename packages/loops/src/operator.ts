import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class LoopsOperator extends Domain.RequestContext<LoopsOperator>()(
  "Loops/Operator",
  Schema.Struct({ authenticated: Schema.Literal(true) })
) {}
