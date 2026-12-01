import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

import { YoutubeVideoId } from "./data.js";
import { Model } from "./model.js";

export const TubeProps = Schema.Struct({
  selected: Model.fields.selected,
  videos: Model.fields.videos,
});

export const TubeState = Schema.Struct({ playing: Model.fields.playing });

export const TubeMessage = UiSchema.TaggedEnum({
  ClickedPlay: { id: YoutubeVideoId },
});
