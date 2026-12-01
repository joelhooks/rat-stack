import { Html } from "@effect/ui/html";
import { Option } from "effect";

import { tubeView } from "../../features/tube/view.js";
import { TubeMessage, TubeProps, TubeState } from "./effect-ui-model.js";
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
      ClickedPlay: ({ id }) =>
        $.evolve({
          playing: playingAfterClick($.props.videos, $.model.playing, id),
        }),
    }),
  view: (h, model) => tubeView(h, { ...h.props, ...model }),
});
