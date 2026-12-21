import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Identity, Scope, Timestamp } from "./classifier.ts";
import { DecisionSchema } from "./decision.ts";
import { Loop, LoopHistory, LoopHistoryLive, RecentLoops } from "./loop.ts";

export const ReplayModeSchema = Schema.Literals(["apply", "shadow"]);

export type ReplayMode = typeof ReplayModeSchema.Type;

export const DecisionRecord = Schema.Struct({
  eventId: Identity,
  person: Identity,
  scope: Scope,
  at: Timestamp,
  decision: DecisionSchema,
});

export const DecisionRecorded = Domain.Event(
  "DecisionRecorded",
  DecisionRecord.fields
);

export const RecordDecision = Domain.Command("RecordDecision", {
  target: Identity,
  input: DecisionRecord.fields,
  events: [DecisionRecorded],
  reply: { record: Schema.NullOr(DecisionRecord) },
});

export const DecisionRefined = Domain.Event(
  "DecisionRefined",
  DecisionRecord.fields
);

export const RefineDecision = Domain.Command("RefineDecision", {
  target: Identity,
  input: DecisionRecord.fields,
  events: [DecisionRefined],
  reply: { record: Schema.NullOr(DecisionRecord) },
});

const decisionRecord = ({
  eventId,
  person,
  scope,
  at,
  decision,
}: typeof DecisionRecord.Type) => ({ eventId, person, scope, at, decision });

export const EventDecision = Domain.Aggregate("EventDecision", {
  id: Identity,
  state: Schema.NullOr(DecisionRecord),
  initial: null,
  commands: [RecordDecision, RefineDecision],
  decide: {
    RecordDecision: (
      _,
      { eventId, person, scope, at, decision },
      { version }
    ) =>
      version === 0
        ? [new DecisionRecorded({ eventId, person, scope, at, decision })]
        : [],
    RefineDecision: (state, command) =>
      state?.decision.kind === "Escalate" &&
      command.decision.kind !== "Escalate" &&
      state.eventId === command.eventId &&
      state.person === command.person &&
      state.scope === command.scope &&
      state.at === command.at
        ? [new DecisionRefined(decisionRecord(command))]
        : [],
  },
  evolve: {
    DecisionRecorded: (_, event) => decisionRecord(event),
    DecisionRefined: (_, event) => decisionRecord(event),
  },
  reply: {
    RecordDecision: (record) => ({ record }),
    RefineDecision: (record) => ({ record }),
  },
});

export const Loops = Domain.Model("Loops", {
  aggregates: [Loop, EventDecision],
  views: [LoopHistory, RecentLoops],
});

export const LoopsLive = Loops.layer(LoopHistoryLive, {
  lazy: ["LoopHistory"],
});

export const LoopsApi = Domain.Api("LoopsApi", {
  model: Loops,
  commands: ["ImportLoop"],
  views: ["LoopHistory"],
  streams: [],
  queries: [],
});
