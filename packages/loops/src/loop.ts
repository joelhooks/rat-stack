import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { RequireLoopsOperator, validateLoopsOperator } from "./access.ts";
import {
  CandidateLoopSchema,
  Identity,
  LoopSummary,
  LoopTitle,
  Scope,
  Timestamp,
} from "./classifier.ts";
import { eventLoopId } from "./decision.ts";

export const importedLoopId = (source: string, externalId: string) =>
  JSON.stringify(["import", source, externalId]);

const Ownership = { person: Identity, scope: Scope };

const Opening = {
  ...Ownership,
  title: Identity,
  summary: Schema.optional(LoopSummary),
  opened: Timestamp,
  projectId: Schema.optional(Identity),
};

const EventEvidence = Schema.Struct({ eventId: Identity });

const ImportEvidence = Schema.Struct({
  source: Identity,
  externalId: Identity,
});

const Change = Schema.Literals(["advance", "waiting", "close"]);

export const LoopOpened = Domain.Event("LoopOpened", {
  ...Opening,
  evidence: Schema.Union([EventEvidence, ImportEvidence]),
});

const Changing = {
  ...Ownership,
  eventId: Identity,
  at: Timestamp,
  action: Change,
};

export const LoopChanged = Domain.Event("LoopChanged", Changing);

export const WrongLoopTarget = Domain.Rejection(
  "WrongLoopTarget",
  {},
  {
    description: "Use the loop ID derived from the source and external ID.",
  }
);

export const LoopOwnershipConflict = Domain.Rejection(
  "LoopOwnershipConflict",
  {},
  {
    description: "This loop belongs to a different person or scope.",
  }
);

export const LoopNotFound = Domain.Rejection(
  "LoopNotFound",
  {},
  {
    description: "Open or import the loop before applying an update.",
  }
);

export const StaleLoopUpdate = Domain.Rejection(
  "StaleLoopUpdate",
  {},
  {
    description: "The loop is already closed or has a later update.",
  }
);

export const ImportLoop = Domain.Command("ImportLoop", {
  target: Identity,
  middleware: [RequireLoopsOperator],
  input: { ...ImportEvidence.fields, ...Opening },
  events: [LoopOpened],
  rejects: [WrongLoopTarget, LoopOwnershipConflict],
});

export const OpenLoop = Domain.Command("OpenLoop", {
  target: Identity,
  input: { ...Ownership, eventId: Identity, at: Timestamp, title: LoopTitle },
  events: [LoopOpened],
  rejects: [WrongLoopTarget, LoopOwnershipConflict],
});

export const UpdateLoop = Domain.Command("UpdateLoop", {
  target: Identity,
  input: Changing,
  events: [LoopChanged],
  rejects: [LoopNotFound, LoopOwnershipConflict, StaleLoopUpdate],
});

const Summary = CandidateLoopSchema.mapFields(
  ({ loopId: _loopId, ...fields }) => fields
);

const State = Schema.Struct({
  summary: Schema.NullOr(Summary),
  eventIds: Schema.Array(Identity),
});

const samePartition = (
  left: typeof ScopeOwner.Type,
  right: typeof ScopeOwner.Type
) => left.person === right.person && left.scope === right.scope;

const ScopeOwner = Schema.Struct(Ownership);

const openedSummary = ({
  person,
  scope,
  title,
  summary,
  opened,
  projectId,
}: typeof LoopOpened.Type): typeof Summary.Type => ({
  person,
  scope,
  title,
  summary,
  opened,
  updated: opened,
  state: "open",
  projectId,
});

const stateAfterChange = {
  advance: "open",
  waiting: "waiting",
  close: "closed",
} as const satisfies Record<typeof Change.Type, (typeof Summary.Type)["state"]>;

const changedSummary = (
  summary: typeof Summary.Type,
  event: typeof LoopChanged.Type
): typeof Summary.Type => ({
  ...summary,
  state: stateAfterChange[event.action],
  updated: event.at,
});

export const Loop = Domain.Aggregate("Loop", {
  id: Identity,
  state: State,
  initial: { summary: null, eventIds: [] },
  commands: [ImportLoop, OpenLoop, UpdateLoop],
  decide: {
    ImportLoop: (
      state,
      { source, externalId, person, scope, title, summary, opened, projectId },
      { id }
    ) => {
      if (id !== importedLoopId(source, externalId)) {
        return new WrongLoopTarget();
      }

      if (state.summary !== null) {
        return samePartition(state.summary, { person, scope })
          ? []
          : new LoopOwnershipConflict();
      }

      return [
        new LoopOpened({
          person,
          scope,
          title,
          summary,
          opened,
          projectId,
          evidence: { source, externalId },
        }),
      ];
    },
    OpenLoop: (state, { eventId, person, scope, at, title }, { id }) => {
      if (id !== eventLoopId(eventId)) {
        return new WrongLoopTarget();
      }

      if (state.summary !== null) {
        return samePartition(state.summary, { person, scope })
          ? []
          : new LoopOwnershipConflict();
      }

      return [
        new LoopOpened({
          person,
          scope,
          title,
          opened: at,
          evidence: { eventId },
        }),
      ];
    },
    UpdateLoop: (
      { summary, eventIds },
      { person, scope, eventId, at, action }
    ) => {
      if (summary === null) {
        return new LoopNotFound();
      }

      if (!samePartition(summary, { person, scope })) {
        return new LoopOwnershipConflict();
      }

      if (eventIds.includes(eventId)) {
        return [];
      }

      if (summary.state === "closed" || at < summary.updated) {
        return new StaleLoopUpdate();
      }

      return [new LoopChanged({ person, scope, eventId, at, action })];
    },
  },
  evolve: {
    LoopOpened: (state, event) => ({
      summary: openedSummary(event),
      eventIds:
        "eventId" in event.evidence ? [event.evidence.eventId] : state.eventIds,
    }),
    LoopChanged: (state, event) => ({
      summary:
        state.summary === null ? null : changedSummary(state.summary, event),
      eventIds: [...state.eventIds, event.eventId],
    }),
  },
});

export const LoopHistory = Domain.View("LoopHistory", {
  from: [Loop],
  key: Loop,
  middleware: [RequireLoopsOperator],
  state: Schema.NullOr(Summary),
  initial: null,
  events: [LoopOpened, LoopChanged],
  emit: {
    LoopOpened: (event) => event,
    LoopChanged: (event) => event,
  },
  evolve: {
    LoopOpened: (_, event) => openedSummary(event),
    LoopChanged: (state, event): typeof Summary.Type | null =>
      state === null ? null : changedSummary(state, event),
  },
});

export const LoopHistoryLive = LoopHistory.toLayer(
  Effect.succeed(validateLoopsOperator)
);

export const partitionKey = (owner: typeof ScopeOwner.Type) =>
  JSON.stringify([owner.person, owner.scope]);

const recentFirst = (
  left: typeof CandidateLoopSchema.Type,
  right: typeof CandidateLoopSchema.Type
) => right.updated - left.updated || (left.loopId < right.loopId ? -1 : 1);

export const RecentLoops = Domain.View("RecentLoops", {
  from: [Loop],
  key: Identity,
  keyOf: {
    LoopOpened: ({ event }) => partitionKey(event),
    LoopChanged: ({ event }) => partitionKey(event),
  },
  state: Schema.Array(CandidateLoopSchema),
  initial: [],
  evolve: {
    LoopOpened: (state, event, { source }) =>
      [...state, { ...openedSummary(event), loopId: source.id }].toSorted(
        recentFirst
      ),
    LoopChanged: (state, event, { source }) =>
      state
        .flatMap((loop) => {
          if (loop.loopId !== source.id) {
            return [loop];
          }

          return event.action === "close"
            ? []
            : [{ ...changedSummary(loop, event), loopId: loop.loopId }];
        })
        .toSorted(recentFirst),
  },
});
