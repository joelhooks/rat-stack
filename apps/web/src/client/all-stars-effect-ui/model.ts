import { CommunityIndex, CafePersonSummary } from "@rat-stack/core/contracts";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { effectUiHandoff } from "../effect-ui-handoff.js";
import { GlossaryLinks } from "../glossary.js";

export const AllStarsProps = Schema.Struct({
  glossary: Schema.optionalKey(GlossaryLinks),
  community: CommunityIndex,
  people: Schema.Array(CafePersonSummary),
});

export const AllStarsHandoff = effectUiHandoff(AllStarsProps);

export const allStarsRootId = "all-stars-effect-ui";

export const allStarsHandoffId = "all-stars-effect-ui-handoff";

export const Model = Schema.Struct({
  query: Schema.String,
});

export type State = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Search: { query: Schema.String },
});

export type Props = typeof AllStarsProps.Type;
