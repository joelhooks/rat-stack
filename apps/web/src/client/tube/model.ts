import { Option, Schema } from "effect";

import { TubeVideo, YoutubeVideoId } from "./data.js";

export const Model = Schema.Struct({
  playing: Schema.OptionFromOptional(YoutubeVideoId),
  selected: Schema.OptionFromOptional(YoutubeVideoId),
  videos: Schema.Array(TubeVideo),
});

export type TubeModel = typeof Model.Type;

export const playingAfterClick = (
  videos: readonly Pick<TubeModel["videos"][number], "id">[],
  playing: TubeModel["playing"],
  id: string
) => (videos.some((video) => video.id === id) ? Option.some(id) : playing);
