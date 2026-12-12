import { Schema } from "effect";

export const Tab = Schema.Literals([
  "calls",
  "contracts",
  "machines",
  "session",
]);

export type InspectorTab = typeof Tab.Type;

export const InspectorRequest = Schema.TaggedUnion({
  Failed: { message: Schema.String },
  Idle: {},
  Pending: {},
});

export const idleRequest = InspectorRequest.cases.Idle.make({});

export const pendingRequest = InspectorRequest.cases.Pending.make({});

export const Model = Schema.Struct({
  capability: Schema.String,
  from: Schema.String,
  generation: Schema.Finite,
  input: Schema.String,
  open: Schema.Boolean,
  person: Schema.Option(Schema.String),
  personName: Schema.String,
  request: InspectorRequest,
  tab: Tab,
  to: Schema.String,
  value: Schema.Json,
});

export type InspectorModel = typeof Model.Type;
