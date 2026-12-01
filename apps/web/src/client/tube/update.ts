import type { Update } from "foldkit";

import { Message } from "./message.js";
import type { TubeMessage } from "./message.js";
import { playingAfterClick } from "./model.js";
import type { TubeModel } from "./model.js";

export const update = (
  model: TubeModel,
  message: TubeMessage
): Update.Return<TubeModel, TubeMessage> =>
  Message.match<Update.Return<TubeModel, TubeMessage>>(message, {
    ClickedPlay: ({ id }) => {
      const playing = playingAfterClick(model.videos, model.playing, id);

      return {
        model: playing === model.playing ? model : { ...model, playing },
      };
    },
  });
