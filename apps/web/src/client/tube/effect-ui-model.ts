import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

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
  Index: { glossary: Model.fields.glossary, cards: Schema.Array(Card) },
  Video: {
    glossary: Model.fields.glossary,
    related: Schema.Array(Related),
    selected: Selected,
  },
});

export type TubeCard = typeof Card.Type;

export type SelectedVideo = typeof Selected.Type;

export type TubePropsValue = typeof TubeProps.Type;

export type TubeVideoProps = typeof TubeProps.cases.Video.Type;

const StartSeconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const TubeState = Schema.Struct({
  playing: Model.fields.playing,
  startAt: Schema.OptionFromOptional(StartSeconds),
  seeks: Schema.Int.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
});

export const TubeMessage = UiSchema.TaggedEnum({
  ClickedPlay: { id: YoutubeVideoId },
  RequestedSeek: { id: YoutubeVideoId, seconds: StartSeconds },
});

export const tubeSeekEvent = "rat:tube-seek";

export const TubeSeekDetail = Schema.Struct({
  id: YoutubeVideoId,
  seconds: StartSeconds,
});

export const activePlayer = Html.ref("TubeActivePlayer", "div");
