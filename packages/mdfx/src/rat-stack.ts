import { Schema } from "effect";

import { defineMdfxRegistry } from "./registry.ts";

export const ratStackMdfxRegistry = defineMdfxRegistry({
  AgentOnly: { children: "markdown", props: Schema.Struct({}) },
  AgentPointer: { children: "none", props: Schema.Struct({}) },
  CopyPrompt: {
    children: "none",
    props: Schema.Struct({
      audience: Schema.optionalKey(Schema.Literal("agent")),
      id: Schema.String,
      variant: Schema.optionalKey(Schema.Literals(["primary", "text"])),
    }),
  },
  Diagram: {
    children: "markdown",
    props: Schema.Struct({ alt: Schema.String }),
  },
  HumanOnly: { children: "markdown", props: Schema.Struct({}) },
  PeerPins: { children: "none", props: Schema.Struct({}) },
  PeerRoster: { children: "none", props: Schema.Struct({}) },
  PeerSources: { children: "none", props: Schema.Struct({}) },
  PeersAlsoSeen: { children: "none", props: Schema.Struct({}) },
  Ref: {
    children: "none",
    props: Schema.Struct({ id: Schema.String, page: Schema.String }),
  },
  Sources: { children: "none", props: Schema.Struct({}) },
});
