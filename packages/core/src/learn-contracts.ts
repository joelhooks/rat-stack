import { defineContract } from "@rat-stack/capability/contract";
import { Predicate, Schema } from "effect";

import {
  CardSchema,
  LearnContextSchema,
  LearnDepthSchema,
  LearnError,
  LearnEventSchema,
  LearnPreferencesChangeSchema,
  LearnPreferencesSchema,
  LearnSelectionSchema,
  PresentationSchema,
  ProgressSchema,
  SuppliedProgressSchema,
} from "./learn-model.js";

export const CardIndexEntrySchema = Schema.Struct({
  claim: CardSchema.fields.claim,
  id: CardSchema.fields.id,
  kind: CardSchema.fields.kind,
  prerequisites: CardSchema.fields.prerequisites,
  routePath: CardSchema.fields.routePath,
});

export const LearnDeckSchema = Schema.Struct({
  cards: Schema.Array(CardSchema),
  version: Schema.Literal(1),
});

export const LearnDeckIndexSchema = Schema.Struct({
  index: Schema.Array(CardIndexEntrySchema),
  version: Schema.Literal(1),
});

export const learnDeckContract = defineContract("learnDeck", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "List the public, source-derived concept deck. Without index this is the full deck, every card in full. Pass index: true for each card's id, kind, claim, prerequisites and route; call learnNext with {} to start learning, and learnCard for one card.",
  failure: LearnError,
  input: Schema.Struct({
    index: Schema.optional(Schema.Boolean).annotate({
      description: "Return the slim index instead of full cards.",
    }),
  }),
  output: Schema.Union([LearnDeckSchema, LearnDeckIndexSchema]).check(
    Schema.makeFilter(Predicate.isReadonlyObject, {
      toJsonSchema: () => ({ type: "object" }),
    })
  ),
});

export const learnCardContract = defineContract("learnCard", {
  guide: {
    example: { depth: "paragraph", id: "lore.context-and-requirements" },
  },
  annotations: { idempotent: true, readOnly: true },
  description: "Read one concept card at the requested explanation depth.",
  failure: LearnError,
  input: Schema.Struct({ depth: LearnDepthSchema, id: CardSchema.fields.id }),
  output: PresentationSchema,
});

export const learnNextContract = defineContract("learnNext", {
  guide: { example: {}, job: "Start learning, one concept at a time" },
  annotations: { idempotent: true, readOnly: true },
  description:
    "Select concepts in play, resolving unintroduced prerequisites first. Without context, offer the next concept in deck order. Omitted progress means none yet. Selection records no presentation.",
  failure: LearnError,
  input: Schema.Struct({
    context: Schema.optional(LearnContextSchema),
    progress: SuppliedProgressSchema,
  }),
  output: LearnSelectionSchema,
});

export const learnRecordContract = defineContract("learnRecord", {
  guide: {
    example: {
      event: {
        at: 0,
        depth: "line",
        id: "lore.context-and-requirements",
        kind: "shown",
        version: 1,
      },
    },
  },
  annotations: { idempotent: false, readOnly: true },
  description:
    "Fold a presentation or learning event into supplied progress; omitted progress means none yet. The public server stores nothing.",
  failure: LearnError,
  input: Schema.Struct({
    event: LearnEventSchema,
    progress: SuppliedProgressSchema,
  }),
  output: ProgressSchema,
});

export const learnPreferencesContract = defineContract("learnPreferences", {
  annotations: { idempotent: true, readOnly: true },
  description:
    "Read local display preferences: width, visual style and snippet terseness. Without a preferences file, the default is narrow inline text with full snippets. Preferences never leave the machine.",
  failure: LearnError,
  input: Schema.Struct({}),
  output: LearnPreferencesSchema,
});

export const learnSetPreferencesContract = defineContract(
  "learnSetPreferences",
  {
    annotations: { idempotent: true, readOnly: false },
    description:
      "Change local display preferences when the operator asks. Omitted fields keep their current value.",
    failure: LearnError,
    input: LearnPreferencesChangeSchema,
    output: LearnPreferencesSchema,
  }
);
