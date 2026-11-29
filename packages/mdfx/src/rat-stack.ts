import { Schema } from "effect";

import { defineMdfxRegistry } from "./registry.ts";

const RefTarget = Schema.Struct({
  target: Schema.String.check(
    Schema.isPattern(/^(?:\/[^#\s]*(?:#[a-zA-Z][\w-]*)?|#[a-zA-Z][\w-]*)$/u)
  ),
});

const LegacyRef = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-zA-Z][\w-]*$/u)),
  page: Schema.String.check(Schema.isPattern(/^\//u)),
});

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
    placement: "nested",
    props: Schema.Union([RefTarget, LegacyRef]),
    text: (props) =>
      "target" in props ? props.target : `${props.page}#${props.id}`,
  },
  Sources: { children: "none", props: Schema.Struct({}) },
});
