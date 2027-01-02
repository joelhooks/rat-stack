import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

import { DecisionId, DeskName, PersonId, Reference } from "./values.ts";

export const DecisionActor = Schema.TaggedUnion({
  Desk: { deskName: DeskName },
  Switchboard: {},
  SideChatAgent: { decisionId: DecisionId, threadId: Reference },
  Person: {
    personId: PersonId,
    sideChatEdits: Schema.optional(Schema.Boolean),
    sideChatClose: Schema.optional(Schema.Boolean),
    sideChatTie: Schema.optional(Schema.Boolean),
    sideChatAnswers: Schema.optional(Schema.Boolean),
  },
});

export type DecisionActorTag = (typeof DecisionActor.Type)["_tag"];

export class DecisionActorPrincipal extends Domain.RequestContext<DecisionActorPrincipal>()(
  "DecisionDomain/DecisionActorPrincipal",
  DecisionActor
) {}
