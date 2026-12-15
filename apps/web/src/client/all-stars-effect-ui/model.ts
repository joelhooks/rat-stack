import {
  CommunityIndex,
  Relation,
  adjacent,
  CafePersonSummary,
} from "@rat-stack/core/contracts";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { effectUiHandoff } from "../effect-ui-handoff.js";

export const AllStarsProps = Schema.Struct({
  community: CommunityIndex,
  people: Schema.Array(CafePersonSummary),
});

export const AllStarsHandoff = effectUiHandoff(AllStarsProps);

export const allStarsRootId = "all-stars-effect-ui";

export const allStarsHandoffId = "all-stars-effect-ui-handoff";

export const Model = Schema.Struct({
  query: Schema.String,
  selectedNodeId: Schema.String,
  expandedRelation: Schema.NullOr(Relation),
  selectedEvidenceId: Schema.NullOr(Schema.String),
  history: Schema.Array(Schema.String),
});

export type State = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Search: { query: Schema.String },
  Pivot: { id: Schema.String },
  Expand: { relation: Relation },
  Inspect: { id: Schema.String },
  Back: {},
  Reset: {},
  Escape: {},
  Restore: { id: Schema.String, history: Schema.Array(Schema.String) },
  Navigated: {},
});

export type Props = typeof AllStarsProps.Type;

export const initial = (props: Props): State => {
  const selectedNodeId = `profile:${
    (props.people.find((person) => person.kind === "person") ?? props.people[0])
      ?.id
  }`;

  const [first] = adjacent(props.community, selectedNodeId);

  return {
    query: "",
    selectedNodeId,
    expandedRelation: first?.edge.kind ?? null,
    selectedEvidenceId: first?.node.id ?? null,
    history: [],
  };
};

export const select = (
  props: Props,
  model: State,
  id: string,
  history: readonly string[]
): State => {
  if (!Object.hasOwn(props.community.nodes, id)) {
    return initial(props);
  }

  const [first] = adjacent(props.community, id);

  return {
    ...model,
    selectedNodeId: id,
    expandedRelation: first?.edge.kind ?? null,
    selectedEvidenceId: first?.node.id ?? null,
    history,
  };
};

export const transition = (
  props: Props,
  model: State,
  message: typeof Message.Type
): State =>
  Message.match(message, {
    Search: ({ query }) => ({ ...model, query }),
    Pivot: ({ id }) =>
      select(
        props,
        model,
        id,
        id === model.selectedNodeId
          ? model.history
          : [...model.history, model.selectedNodeId]
      ),
    Expand: ({ relation }) => ({
      ...model,
      expandedRelation: model.expandedRelation === relation ? null : relation,
      selectedEvidenceId: null,
    }),
    Inspect: ({ id }) => ({
      ...model,
      selectedEvidenceId: model.selectedEvidenceId === id ? null : id,
    }),
    Back: () =>
      select(
        props,
        model,
        model.history.at(-1) ?? model.selectedNodeId,
        model.history.slice(0, -1)
      ),
    Reset: () => initial(props),
    Escape: () => {
      if (model.selectedEvidenceId !== null) {
        return { ...model, selectedEvidenceId: null };
      }

      return model.expandedRelation === null
        ? { ...model, query: "" }
        : { ...model, expandedRelation: null };
    },
    Restore: ({ id, history }) => select(props, model, id, history),
    Navigated: () => model,
  });
