import { Effect, FiberHandle, Stream } from "effect";

import { validTimeoutMs } from "./contracts.js";
import type { Expression, Transcript, Turn } from "./contracts.js";
import { CallRefused } from "./errors.js";
import type { ReplyRefused } from "./errors.js";
import { tagRouter } from "./expressive-tags.js";
import { LlmProvider, SttProvider, TtsProvider } from "./ports.js";
import type { Prompt } from "./prompt.js";
import type { VoiceSession } from "./session.js";

export interface Conversation {
  readonly modelIdleTimeoutMs?: number;
  readonly greeting: string;
  readonly revision: () => string;
  readonly clock: () => string;
  readonly prompt: (
    turn: typeof Turn.Type,
    clock: string,
    notes: readonly string[],
    reason: Effect.Success<ReturnType<VoiceSession["recallResult"]>>["reason"]
  ) => Prompt;
}

export const converse = Effect.fn("Voice.converse")(
  function* converse(session: VoiceSession, options: Conversation) {
    const { modelIdleTimeoutMs = 15_000 } = options;

    if (!validTimeoutMs(modelIdleTimeoutMs)) {
      return yield* new CallRefused({ reason: "invalid" });
    }

    const model = yield* LlmProvider;
    const recognition = yield* SttProvider;
    const synthesis = yield* TtsProvider;

    const generation = yield* FiberHandle.make<
      unknown,
      CallRefused | ReplyRefused
    >();

    const speak = Effect.fn("Voice.speak")(function* speak(
      id: number,
      chunks: Stream.Stream<string, CallRefused>
    ) {
      const router = tagRouter(session.profiles.tts.model);
      const cues: (typeof Expression.Type)[] = [];

      const text = chunks.pipe(
        Stream.map((chunk) => {
          const routed = router.push(chunk);
          cues.push(...routed.expressions);

          return routed.speech;
        }),
        Stream.concat(
          Stream.fromEffect(Effect.sync(() => router.finish().speech))
        ),
        Stream.filter((chunk) => chunk.length > 0)
      );

      let received = false;
      yield* synthesis.synthesize(session.profiles.tts, text).pipe(
        Stream.runForEach(({ audio, sampleRate, channels, words }) => {
          received = true;

          return session.push(
            id,
            { audio, sampleRate, channels, words, expressions: cues.splice(0) },
            "wait"
          );
        })
      );

      if (!received) {
        return yield* new CallRefused({ reason: "synthesis" });
      }

      return yield* session.finish(id);
    });

    const generate = Effect.fnUntraced(function* generate(
      id: number,
      chunks: Stream.Stream<string, CallRefused>
    ) {
      yield* FiberHandle.run(
        generation,
        speak(id, chunks).pipe(
          Effect.catch((error) =>
            Effect.asVoid(
              session.fail(id, error.reason === "model" ? "model" : "synthesis")
            )
          )
        )
      );
    });

    const start = Effect.fnUntraced(function* start(
      turn: typeof Turn.Type,
      final: boolean
    ) {
      const id = yield* session.prepare(turn);
      const recall = yield* session.recallResult(turn);

      const prompt = options.prompt(
        turn,
        options.clock(),
        "value" in recall ? recall.value.notes : [],
        recall.reason
      );

      if (final) {
        yield* session.commit(id, turn);
      }

      yield* generate(
        id,
        model.generate(prompt).pipe(
          Stream.filter((chunk) => chunk.length > 0),
          Stream.mapError(() => new CallRefused({ reason: "model" })),
          Stream.timeoutOrElse({
            duration: modelIdleTimeoutMs,
            orElse: () => Stream.fail(new CallRefused({ reason: "model" })),
          })
        )
      );
    });

    const handle = Effect.fnUntraced(function* handle({
      event,
      text,
    }: typeof Transcript.Type) {
      const { phase, replyId } = session.status();

      if (phase === "closed" || phase === "greeting") {
        return;
      }

      const turn = { text, revision: options.revision() };

      if (event === "resumed" || phase === "speaking") {
        yield* session.interrupt(replyId);
        yield* FiberHandle.clear(generation);
      }

      if (!/[^.!?\s]/u.test(text)) {
        return;
      }

      if (event === "interim" || event === "resumed") {
        yield* session.prewarm(turn);

        return;
      }

      if (phase === "prepared") {
        if (event === "final") {
          const committed = yield* session.commit(replyId, turn).pipe(
            Effect.as(true),
            Effect.catchTag("ReplyRefused", (error) =>
              error.reason === "mismatch" || error.reason === "stale"
                ? Effect.succeed(false)
                : Effect.fail(error)
            )
          );

          if (committed) {
            return;
          }
        } else {
          yield* session.interrupt(replyId);
        }

        yield* FiberHandle.clear(generation);
      }

      yield* start(turn, event === "final");
    });

    const greeting = yield* session.startGreeting();
    yield* generate(greeting, Stream.succeed(options.greeting));

    const listen = recognition
      .listen(session.profiles.stt)
      .pipe(Stream.runForEach(handle));

    return yield* Effect.raceFirst(
      listen,
      Effect.raceFirst(
        FiberHandle.join(generation),
        session.stopped.pipe(Effect.ensuring(Effect.orDie(session.close())))
      )
    );
  },
  (work, session) => {
    const whenClosed = (
      refusal: ReplyRefused
    ): Effect.Effect<void, CallRefused | ReplyRefused> =>
      session.status().phase === "closed"
        ? session.stopped
        : Effect.fail(refusal);

    return Effect.catchTag(work, "ReplyRefused", whenClosed);
  },
  Effect.scoped,
  (work, session) => Effect.ensuring(work, Effect.orDie(session.close()))
);
