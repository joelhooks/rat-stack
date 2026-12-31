import { Effect } from "effect";

import type { LipFrame, LipInput, LipSender } from "./lip-sender.js";

export const replyLips = (id: number) => {
  let waiting: LipFrame[] | undefined = [];
  let input: LipInput | undefined;
  let sender: LipSender | undefined;
  let handed = false;

  const cut = () => {
    if (waiting) {
      waiting.length = 0;
    }

    if (input) {
      sender?.cut(input.name);
    }

    waiting = undefined;
    input = undefined;
  };

  const start = Effect.fnUntraced(function* start(port: LipSender) {
    if (!waiting) {
      return;
    }

    sender = port;
    input = port.start(String(id));

    if (input) {
      for (const frame of waiting) {
        handed = true;
        yield* input.hand(frame);
      }
    }

    waiting = undefined;
  });

  const accept = (frame: LipFrame) => {
    if (waiting) {
      waiting.push(frame);
    } else if (input) {
      handed = true;

      return input.hand(frame);
    }

    return Effect.void;
  };

  const end = Effect.suspend(() => {
    if (handed && input) {
      return input.end;
    }

    cut();

    return Effect.void;
  });

  return { start, accept, end, cut, handed: () => handed };
};
