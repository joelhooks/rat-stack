import * as Domain from "@alchemy.run/domain";

import { RuledAnswer } from "./values.ts";

export class DecisionAnswered extends Domain.Event("DecisionAnswered", {
  ...RuledAnswer.fields,
}) {}
