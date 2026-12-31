import { createEffectLogic, setupEffect } from "@xstate/effect";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { ReplyId } from "./contracts.js";
import type { CallRefused } from "./errors.js";

export class Playout extends Context.Service<
  Playout,
  {
    readonly run: (replyId: number) => Effect.Effect<void, CallRefused>;
  }
>()("@rat-stack/voice/machine/Playout") {}

const Reply = Schema.Struct({ replyId: ReplyId });

const play = createEffectLogic({
  schemas: { input: Reply },
  effect: ({ input }) => Playout.use((port) => port.run(input.replyId)),
});

const empty = Schema.Struct({});

const context = Schema.Struct({ replyId: Schema.Natural });

export const callMachine = setupEffect({
  actors: { play },
  schemas: {
    context,
    events: {
      OPEN: empty,
      SKIP: empty,
      PREPARE: Reply,
      COMMIT: Reply,
      CUT: Reply,
      CLOSE: empty,
    },
  },
}).createMachine({
  initial: "waiting",
  context: { replyId: 0 },
  on: { CLOSE: { target: ".closed" } },
  states: {
    waiting: {
      on: {
        OPEN: { target: "greeting", context: { replyId: 1 } },
        SKIP: { target: "listening" },
      },
    },
    greeting: {
      invoke: {
        src: "play",
        input: ({ context: state }) => ({ replyId: state.replyId }),
        onDone: { target: "listening" },
        onError: { target: "closed" },
      },
    },
    listening: {
      on: {
        PREPARE: ({ event, context: state }) =>
          event.replyId > state.replyId
            ? { target: "prepared", context: { replyId: event.replyId } }
            : undefined,
      },
    },
    prepared: {
      on: {
        COMMIT: ({ event, context: state }) =>
          event.replyId === state.replyId ? { target: "speaking" } : undefined,
        CUT: ({ event, context: state }) =>
          event.replyId === state.replyId ? { target: "listening" } : undefined,
      },
    },
    speaking: {
      invoke: {
        src: "play",
        input: ({ context: state }) => ({ replyId: state.replyId }),
        onDone: { target: "listening" },
        onError: { target: "closed" },
      },
      on: {
        CUT: ({ event, context: state }) =>
          event.replyId === state.replyId ? { target: "listening" } : undefined,
      },
    },
    closed: { type: "final" },
  },
});
