import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { Drop, ItemDropped } from "./Drop.command.ts";
import { ItemId } from "./Item.id.ts";
import { ItemKept, Keep } from "./Keep.command.ts";
import {
  KindMismatch,
  RecordSighting,
  SightingRecorded,
} from "./RecordSighting.command.ts";
import { RecordSuggestion } from "./RecordSuggestion.command.ts";
import { ItemKind, suggestionItemKind, suggestionSource } from "./Sighting.ts";
import { UnseenItem } from "./UnseenItem.rejection.ts";

const sightingKeyOf = (source: string, observedAt: DateTime.Utc) =>
  `${source.length}:${source}:${DateTime.formatIsoDateUtc(observedAt)}`;

const ItemState = Schema.Struct({
  kind: Schema.NullOr(ItemKind),
  kindSource: Schema.optionalKey(Schema.Literals(["sighting", "suggestion"])),
  sightingKeys: Schema.Array(Schema.String),
  decision: Schema.Literals(["undecided", "kept", "dropped"]),
});

export class Item extends Domain.Aggregate(
  "Item",
  {
    id: ItemId,
    state: ItemState,
    initial: { kind: null, sightingKeys: [], decision: "undecided" },
    commands: [RecordSighting, RecordSuggestion, Keep, Drop],
    decide: {
      RecordSighting: (state, command) => {
        if (
          state.kind !== null &&
          state.kindSource !== "suggestion" &&
          state.kind !== command.kind
        ) {
          return new KindMismatch({
            recorded: state.kind,
            requested: command.kind,
          });
        }

        const sightingKey = sightingKeyOf(command.source, command.observedAt);

        return state.sightingKeys.includes(sightingKey)
          ? []
          : [
              new SightingRecorded({
                kind: command.kind,
                source: command.source,
                observedAt: command.observedAt,
                metrics: command.metrics,
                author: command.author?.toLowerCase(),
                sightingKey,
              }),
            ];
      },
      RecordSuggestion: (state, command) => {
        const source = suggestionSource(command.suggestion.kind);
        const sightingKey = sightingKeyOf(source, command.observedAt);

        return state.sightingKeys.includes(sightingKey)
          ? []
          : [
              new SightingRecorded({
                kind: state.kind ?? suggestionItemKind[command.suggestion.kind],
                source,
                observedAt: command.observedAt,
                metrics: {},
                suggestion: command.suggestion,
                sightingKey,
              }),
            ];
      },
      Keep: (state, command) => {
        if (state.kind === null) {
          return new UnseenItem();
        }

        return state.decision === "kept"
          ? []
          : [new ItemKept({ why: command.why })];
      },
      Drop: (state, command) => {
        if (state.kind === null) {
          return new UnseenItem();
        }

        return state.decision === "dropped"
          ? []
          : [new ItemDropped({ why: command.why })];
      },
    },
    evolve: {
      SightingRecorded: (state, event): typeof ItemState.Type => {
        const sightingKeys = [...state.sightingKeys, event.sightingKey];

        if (event.suggestion === undefined) {
          return {
            ...state,
            kind: event.kind,
            kindSource: "sighting",
            sightingKeys,
          };
        }

        return state.kind === null
          ? {
              ...state,
              kind: event.kind,
              kindSource: "suggestion",
              sightingKeys,
            }
          : { ...state, sightingKeys };
      },
      ItemKept: (state): typeof ItemState.Type => ({
        ...state,
        decision: "kept",
      }),
      ItemDropped: (state): typeof ItemState.Type => ({
        ...state,
        decision: "dropped",
      }),
    },
    reply: {
      RecordSuggestion: (state, events) => ({
        outcome:
          events.length > 0 && state.sightingKeys.length === 1
            ? "new"
            : "merged",
      }),
    },
  },
  {
    description:
      "One canonical URL's observations and editorial decisions, committed atomically.",
  }
) {}
