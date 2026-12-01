import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import { TubePage, TubeVideo, YoutubeVideoId } from "./data.js";
import { Model } from "./model.js";

const Card = TubeVideo.mapFields(
  ({
    basis,
    channel,
    channelUrl,
    checked,
    durationSeconds,
    id,
    published,
    take,
    theme,
    tier,
    title,
    url,
  }) => ({
    basis,
    channel,
    channelUrl,
    checked,
    durationSeconds,
    id,
    published,
    take,
    theme,
    tier,
    title,
    url,
    href: Schema.String,
  })
);

const Summary = TubePage.mapFields(
  ({ concepts, sections, summary, written }) => ({
    concepts,
    sections,
    summary,
    written,
  })
);

const Selected = TubeVideo.mapFields(
  ({
    channel,
    channelUrl,
    durationSeconds,
    id,
    published,
    take,
    theme,
    tier,
    title,
    url,
  }) => ({
    channel,
    channelUrl,
    durationSeconds,
    id,
    page: Schema.optional(Summary),
    published,
    take,
    theme,
    tier,
    title,
    url,
  })
);

const Related = Schema.Struct({
  href: Schema.String,
  id: YoutubeVideoId,
  title: TubeVideo.fields.title,
});

export const TubeProps = Schema.TaggedUnion({
  Index: { cards: Schema.Array(Card) },
  Video: { related: Schema.Array(Related), selected: Selected },
});

export type TubeCard = typeof Card.Type;

export type SelectedVideo = typeof Selected.Type;

export type TubePropsValue = typeof TubeProps.Type;

export type TubeVideoProps = typeof TubeProps.cases.Video.Type;

export const TubeState = Schema.Struct({ playing: Model.fields.playing });

export const TubeMessage = UiSchema.TaggedEnum({
  ClickedPlay: { id: YoutubeVideoId },
});

export const activePlayer = Html.ref("TubeActivePlayer", "div");
