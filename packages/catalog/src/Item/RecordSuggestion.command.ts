import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { OperatorToken } from "../Operator.middleware.ts";
import { ItemId } from "./Item.id.ts";
import { SightingRecorded } from "./RecordSighting.command.ts";
import { SuggestionDetail } from "./Sighting.ts";

export class RecordSuggestion extends Domain.Command(
  "RecordSuggestion",
  {
    target: ItemId,
    middleware: [OperatorToken],
    input: {
      suggestion: SuggestionDetail,
      observedAt: Schema.DateTimeUtcFromString,
    },
    events: [SightingRecorded],
    reply: { outcome: Schema.Literals(["new", "merged"]) },
  },
  {
    description:
      "Queue an outside suggestion as a sighting from source suggestion:<kind>. Repeats of one canonical URL collapse onto its item; an item already observed keeps its recorded kind. Nothing is published until an operator keeps it and the desk opens a content PR.",
  }
) {}
