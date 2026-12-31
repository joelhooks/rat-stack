import { Effect, Schema, Layer, Stream } from "effect";

import { Call } from "./contracts.js";
import type { AudioFrame, RatAffectPacket, Transcript } from "./contracts.js";
import { MemoryUnavailable } from "./errors.js";
import {
  AvatarSink,
  VoiceTransport,
  RecallProvider,
  LlmProvider,
  SttProvider,
  TtsProvider,
} from "./ports.js";

const sameCall = Schema.toEquivalence(Call);

interface Recording {
  readonly admitted?: typeof Call.Type;
  readonly notes?: readonly string[];
  readonly transcripts?: readonly (typeof Transcript.Type)[];
  readonly reply?: readonly string[];
  readonly output?: readonly (typeof AudioFrame.Type)[];
  readonly beforePlay?: (replyId: number) => Effect.Effect<void>;
  readonly beforeDrained?: (replyId: number) => Effect.Effect<void>;
  readonly beforeLookup?: Effect.Effect<void>;
}

export const recordingStudio = (recording: Recording) => {
  const frames: { replyId: number; audio: Uint8Array }[] = [];
  const lips: { replyId: number; packet: Uint8Array }[] = [];

  const affects: { replyId: number; packet: typeof RatAffectPacket.Type }[] =
    [];

  const cleared: number[] = [];
  const queries: string[] = [];
  const synthesized: string[] = [];
  const dropped: number[] = [];
  let online = true;
  let reserved = false;
  let available = true;

  const transport = Layer.succeed(
    VoiceTransport,
    VoiceTransport.of({
      verifyAndReserve: Effect.fn("Studio.verifyAndReserve")((call) =>
        Effect.sync(() => {
          if (
            reserved ||
            !recording.admitted ||
            !sameCall(recording.admitted, call)
          ) {
            return false;
          }

          reserved = true;

          return true;
        })
      ),
      connected: () => online,
      ready: Effect.fn("Studio.ready")(
        (id) => recording.beforePlay?.(id) ?? Effect.void
      ),
      drained: Effect.fn("Studio.drained")(
        (id) => recording.beforeDrained?.(id) ?? Effect.void
      ),
      play: (replyId, audio) => {
        frames.push({ replyId, audio });
      },
      clear: (id) => {
        cleared.push(id);
      },
    })
  );

  const avatar = Layer.succeed(
    AvatarSink,
    AvatarSink.of({
      affect: (replyId, packet) => {
        affects.push({ replyId, packet });
      },
      lips: (replyId, packet) => {
        lips.push({ replyId, packet });
      },
      clear: (id) => {
        dropped.push(id);
      },
    })
  );

  const memory = Layer.succeed(
    RecallProvider,
    RecallProvider.of({
      lookup: Effect.fn("Studio.lookup")(function* lookup(text: string) {
        queries.push(text);
        yield* recording.beforeLookup ?? Effect.void;

        if (!available) {
          return yield* new MemoryUnavailable();
        }

        return recording.notes ?? [];
      }),
    })
  );

  const providers = Layer.mergeAll(
    Layer.succeed(SttProvider, {
      listen: () => Stream.fromIterable(recording.transcripts ?? []),
    }),
    Layer.succeed(LlmProvider, {
      generate: () => Stream.fromIterable(recording.reply ?? []),
    }),
    Layer.succeed(TtsProvider, {
      synthesize: (_, text) =>
        Stream.fromIterableEffect(
          Effect.gen(function* synthesize() {
            const input = (yield* Stream.runCollect(text)).join("");

            if (!input) {
              return [];
            }

            synthesized.push(input);

            return recording.output ?? [];
          })
        ),
    })
  );

  return {
    frames,
    lips,
    affects,
    queries,
    synthesized,
    cleared,
    dropped,
    layer: Layer.mergeAll(transport, avatar, memory, providers),
    disconnect: () => {
      online = false;
    },
    setAvailable: (value: boolean) => {
      available = value;
    },
  };
};
