import { once } from "node:events";

import { Deferred, Effect, Random, Redacted, Schema } from "effect";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      context_id: Schema.optionalKey(Schema.String),
      inputs: Schema.optionalKey(
        Schema.Array(Schema.Struct({ text: Schema.String }))
      ),
      flush: Schema.optionalKey(Schema.Boolean),
      close_context: Schema.optionalKey(Schema.Boolean),
      voice_settings: Schema.optionalKey(
        Schema.Record(Schema.String, Schema.Finite)
      ),
    })
  )
);

export const tone = (samples: number, hz: number) =>
  Int16Array.from({ length: samples }, (_, i) =>
    Math.round(12_000 * Math.sin((2 * Math.PI * hz * i) / 16_000))
  );

export const speechWire = Effect.gen(function* speechWire() {
  const upgrading = yield* Deferred.make<boolean>();
  const abandoned = yield* Deferred.make<boolean>();
  let hold = false;
  let refuseUpgrade = false;
  let release: (() => void) | undefined;
  let acceptPending: (() => void) | undefined;

  const server = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new WebSocketServer({
          host: "127.0.0.1",
          port: 0,
          verifyClient({ req }, accept) {
            if (refuseUpgrade) {
              refuseUpgrade = false;
              accept(false, 503, "Service Unavailable");

              return;
            }

            if (!hold) {
              accept(true);

              return;
            }

            const { socket } = req;

            const onEnd = () => {
              socket.destroy();
              Deferred.doneUnsafe(abandoned, Effect.succeed(true));
            };

            release = () => {
              socket.destroy();
            };

            acceptPending = () => {
              socket.off("end", onEnd);
              release = undefined;
              accept(true);
            };

            socket.once("end", onEnd);
            socket.resume();
            Deferred.doneUnsafe(upgrading, Effect.succeed(true));
          },
        })
    ),
    (socket) =>
      Effect.callback<boolean>((resume) => {
        release?.();

        for (const client of socket.clients) {
          client.terminate();
        }

        socket.close(() => {
          resume(Effect.succeed(true));
        });
      })
  );

  yield* Effect.promise(() => once(server, "listening"));

  const address = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ port: Schema.Int })
  )(server.address());

  const requests: URLSearchParams[] = [];
  const inputs: string[] = [];
  const flushedInputs: string[] = [];
  const settings: Record<string, number>[] = [];
  const connected = yield* Deferred.make<WebSocket>();
  const spoken = yield* Deferred.make<boolean>();
  const prepared = yield* Deferred.make<boolean>();
  let audioBytes = 0;
  let openingSamples = 12_800;
  let replySamples = 32_000;
  let streamDialogueTurns = false;
  let onFlushReceived: ((text: string) => void) | undefined;

  const handleFlush = (
    socket: WebSocket,
    message: ReturnType<typeof decode>
  ) => {
    const direct = message.text?.trim();

    const fromInputs = (message.inputs ?? [])
      .map((item) => item.text.trim())
      .filter((item) => item.length > 0)
      .join(" ");

    const flushedText =
      direct !== undefined && direct.length > 0 ? direct : fromInputs;

    if (message.flush !== true || flushedText.length === 0) {
      return;
    }

    flushedInputs.push(flushedText);
    onFlushReceived?.(flushedText);

    if (!streamDialogueTurns) {
      return;
    }

    const chars = flushedText.split("");
    const durationMs = Math.max(100, chars.length * 40);

    socket.send(
      JSON.stringify({
        context_id: message.context_id,
        audio: Buffer.from(tone(durationMs * 16, 440).buffer).toString(
          "base64"
        ),
        alignment: {
          chars,
          char_start_times_ms: chars.map((_, index) => index * 40),
          char_durations_ms: chars.map(() => 40),
        },
        is_final_audio_for_turn: true,
        is_final: false,
      })
    );
  };

  let nextAlignment:
    | {
        chars: string[];
        char_start_times_ms: number[];
        char_durations_ms: number[];
      }
    | undefined;

  let nextResponse:
    | ((socket: WebSocket, contextId: string | undefined) => void)
    | undefined;

  let closeRequests = 0;
  let activeSynthesis = 0;
  const closeRequested = yield* Deferred.make<WebSocket>();
  const closed = yield* Deferred.make<number>();
  const synthesisConnected = yield* Deferred.make<boolean>();
  const synthesisClosed = yield* Deferred.make<boolean>();
  server.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push(url.searchParams);

    if (url.pathname === "/v2/listen") {
      Deferred.doneUnsafe(connected, Effect.succeed(socket));
      socket.on("close", (code) => {
        Deferred.doneUnsafe(closed, Effect.succeed(code));
      });
    } else {
      activeSynthesis += 1;
      Deferred.doneUnsafe(synthesisConnected, Effect.succeed(true));
      socket.on("close", () => {
        activeSynthesis = Math.max(0, activeSynthesis - 1);
        Deferred.doneUnsafe(synthesisClosed, Effect.succeed(true));
      });
    }

    socket.on("message", (data, binary) => {
      if (binary) {
        if (Buffer.isBuffer(data)) {
          audioBytes += data.length;

          if (
            new Int16Array(
              data.buffer.slice(
                data.byteOffset,
                data.byteOffset + data.byteLength
              )
            ).some((sample) => sample > 2500)
          ) {
            Deferred.doneUnsafe(spoken, Effect.succeed(true));
          }
        }

        return;
      }

      if (!Buffer.isBuffer(data)) {
        return;
      }

      const message = decode(data.toString("utf-8"));

      if (message.type === "CloseStream") {
        closeRequests += 1;
        Deferred.doneUnsafe(closeRequested, Effect.succeed(socket));

        return;
      }

      if (message.voice_settings) {
        settings.push(message.voice_settings);
      }

      if (message.text !== undefined && message.text.trim()) {
        inputs.push(message.text.trim());
      }

      for (const item of message.inputs ?? []) {
        if (item.text.trim()) {
          inputs.push(item.text.trim());
        }
      }

      handleFlush(socket, message);

      if (message.close_context !== true) {
        return;
      }

      if (streamDialogueTurns) {
        socket.send(
          JSON.stringify({
            context_id: message.context_id,
            is_final: true,
          })
        );

        return;
      }

      if (nextResponse) {
        nextResponse(socket, message.context_id);
        nextResponse = undefined;

        return;
      }

      const opening = inputs.length === 1;

      const audio = tone(
        opening ? openingSamples : replySamples,
        opening ? 330 : 880
      );

      const timing =
        url.searchParams.get("model_id") === "eleven_flash_v2_5"
          ? {
              normalizedAlignment: {
                chars: ["O", "K", "."],
                charStartTimesMs: [0, 50, 100],
                charDurationsMs: [50, 50, 20],
              },
              isFinal: true,
            }
          : {
              alignment: nextAlignment ?? {
                chars: ["O", "K", "."],
                char_start_times_ms: [0, 50, 100],
                char_durations_ms: [50, 50, 20],
              },
              is_final: true,
            };

      socket.send(
        JSON.stringify({
          context_id: message.context_id,
          audio: Buffer.from(audio.buffer).toString("base64"),
          ...timing,
        })
      );

      nextAlignment = undefined;

      if (!opening) {
        Deferred.doneUnsafe(prepared, Effect.succeed(true));
      }
    });
  });

  const send = Effect.fnUntraced(function* send(
    event: string,
    transcript: string
  ) {
    const socket = yield* Deferred.await(connected);
    socket.send(
      JSON.stringify({
        type: "TurnInfo",
        event,
        transcript,
        words: transcript ? [{ word: transcript, confidence: 1 }] : [],
        audio_window_start: 0,
        audio_window_end: 0.32,
      })
    );
  });

  return {
    requests,
    inputs,
    flushedInputs,
    settings,
    streamDialogueOnFlush: (listener?: (text: string) => void) => {
      streamDialogueTurns = true;
      onFlushReceived = listener;
    },
    setReplySamples: (samples: number) => {
      replySamples = samples;
    },
    sendDialogueNext: (
      messages: readonly (readonly [ms: number, text?: string])[]
    ) => {
      nextResponse = (socket, contextId) => {
        for (const [index, [ms, text]] of messages.entries()) {
          const chars = text?.split("");

          socket.send(
            JSON.stringify({
              context_id: contextId,
              audio: Buffer.from(tone(ms * 16, 440).buffer).toString("base64"),
              alignment: chars && {
                chars,
                char_start_times_ms: chars.map((_, i) => i * 50),
                char_durations_ms: chars.map(() => 50),
              },
              is_final: index === messages.length - 1,
            })
          );
        }
      };
    },
    alignNext: (words: readonly [string, number, number][]) => {
      nextAlignment = {
        chars: words.map(([text]) => text),
        char_start_times_ms: words.map(([, start]) => start),
        char_durations_ms: words.map((word) => word[2]),
      };
    },
    setOpeningSamples: (samples: number) => {
      openingSamples = samples;
    },
    holdUpgrade: (value = true) => {
      hold = value;
    },
    acceptUpgrade: () => {
      hold = false;
      acceptPending?.();
      acceptPending = undefined;
    },
    refuseNextUpgrade: () => {
      refuseUpgrade = true;
    },
    opening: Deferred.await(upgrading),
    abandoned: Deferred.await(abandoned),
    refuseSpeech: () => {
      nextResponse = (socket, contextId) => {
        socket.send(
          JSON.stringify({ context_id: contextId, error: "unavailable" })
        );
      };
    },
    send,
    spoken: Deferred.await(spoken),
    prepared: Deferred.await(prepared),
    closeRequested: Deferred.await(closeRequested),
    closed: Deferred.await(closed),
    synthesisConnected: Deferred.await(synthesisConnected),
    synthesisClosed: Deferred.await(synthesisClosed),
    state: () => ({ audioBytes, closeRequests, activeSynthesis }),
    options: {
      recognitionKey: Redacted.make(String(yield* Random.nextInt)),
      synthesisKey: Redacted.make(String(yield* Random.nextInt)),
      voice: Redacted.make(String(yield* Random.nextInt)),
      fluxEndpoint: `ws://127.0.0.1:${address.port}/v2/listen`,
      elevenLabsBase: `http://127.0.0.1:${address.port}/v1`,
    },
  };
});
