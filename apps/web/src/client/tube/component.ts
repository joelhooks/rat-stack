import { Component } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Option } from "effect";

import { tubeView } from "../../features/tube/view.js";
import {
  activePlayer,
  TubeMessage,
  TubeProps,
  TubeState,
} from "./effect-ui-model.js";
import { playingAfterClick } from "./model.js";

export const Tube = Html.component({
  name: "Tube",
  props: TubeProps,
  model: TubeState,
  message: TubeMessage,
}).make({
  init: () => ({ playing: Option.none() }),
  update: ($, message) =>
    TubeMessage.match(message, {
      ClickedPlay: ({ id }) => {
        const playing = playingAfterClick(
          TubeProps.match($.props, {
            Index: ({ cards }) => cards,
            Video: ({ selected }) => [selected],
          }),
          $.model.playing,
          id
        );

        return playing === $.model.playing
          ? $.model
          : $.evolve({ playing }).run(
              HtmlCommand.focus(activePlayer, () => Component.noop)
            );
      },
    }),
  view: (h, { playing }) => tubeView(h, h.props, playing),
});
