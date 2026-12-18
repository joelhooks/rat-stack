import { ReadOutput, SearchOutput } from "@rat-stack/core/contracts";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { AppRoute } from "../../features/route.js";
import { effectUiHandoff } from "../effect-ui-handoff.js";

export const SearchState = UiSchema.TaggedEnum({
  Failed: {},
  Idle: {},
  Loaded: { result: SearchOutput },
  Loading: {},
});

export const ReadState = UiSchema.TaggedEnum({
  Failed: { message: Schema.String },
  Idle: {},
  Loaded: { document: ReadOutput },
  Loading: {},
  Missing: { message: Schema.String },
});

export const Model = Schema.Struct({
  generation: Schema.Finite,
  query: Schema.String,
  ready: Schema.Boolean,
  read: ReadState,
  route: AppRoute,
  search: SearchState,
});

export type DocsModel = typeof Model.Type;

export const docsRootId = "docs-effect-ui";

export const docsHandoffId = "docs-effect-ui-handoff";

export const DocsProps = Schema.Struct({
  showAgentGuide: Schema.optionalKey(Schema.Boolean),
});

export const DocsHandoff = effectUiHandoff(DocsProps);

export const initialModel: DocsModel = {
  generation: 0,
  query: "",
  ready: false,
  read: ReadState.Idle(),
  route: AppRoute.Search({ q: Option.none() }),
  search: SearchState.Idle(),
};
