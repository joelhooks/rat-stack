import { Option, Schema } from "effect";
import { Component } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { tubeView } from "../../features/tube/view.js";
import {
  activePlayer,
  TubeMessage,
  TubeProps,
  TubeSeekDetail,
  tubeSeekEvent,
  TubeState,
} from "./effect-ui-model.js";
import { playingAfterClick } from "./model.js";

const decodeSeek = Schema.decodeUnknownOption(TubeSeekDetail);

const propVideos = (props: typeof TubeProps.Type) =>
  TubeProps.match(props, {
    Index: ({ cards }) => cards,
    Video: ({ selected }) => [selected],
  });

export const Tube = Html.component({
  name: "Tube",
  props: TubeProps,
  model: TubeState,
  message: TubeMessage,
}).make({
  init: () => ({ playing: Option.none(), seeks: 0, startAt: Option.none() }),
  update: ($, message) =>
    TubeMessage.match(message, {
      ClickedPlay: ({ id }) => {
        const playing = playingAfterClick(
          propVideos($.props),
          $.model.playing,
          id
        );

        return playing === $.model.playing
          ? $.model
          : $.evolve({ playing, startAt: Option.none() }).run(
              HtmlCommand.focus(activePlayer, () => Component.noop)
            );
      },
      RequestedSeek: ({ id, seconds }) =>
        propVideos($.props).some((video) => video.id === id)
          ? $.evolve({
              playing: Option.some(id),
              seeks: $.model.seeks + 1,
              startAt: Option.some(seconds),
            }).run(HtmlCommand.focus(activePlayer, () => Component.noop))
          : $.model,
    }),
  subscriptions: () => [
    HtmlSubscription.onCustomEvent(tubeSeekEvent, ({ detail }) =>
      Option.getOrUndefined(
        Option.map(decodeSeek(detail), (seek) =>
          TubeMessage.RequestedSeek(seek)
        )
      )
    ),
  ],
  view: (h, model) => tubeView(h, h.props, model),
});
