import {
  Cause,
  Deferred,
  Effect,
  FiberHandle,
  Option,
  Redacted,
  Stream,
} from "effect";

import { validTimeoutMs } from "./contracts.js";
import type { Expression, Transcript, Turn } from "./contracts.js";
import { CallRefused } from "./errors.js";
import type { ReplyRefused } from "./errors.js";
import { tagRouter } from "./expressive-tags.js";
import { heardText } from "./history.js";
import type { ReplyText } from "./history.js";
import { LlmProvider, SttProvider, TtsProvider } from "./ports.js";
import type { History, HistoryEntry, Prompt, RecallReason } from "./prompt.js";
import { replyErrorType } from "./reply-error.js";
import type { VoiceSession } from "./session.js";
import { TimingReply } from "./timing-reply.js";
import { VoiceTiming } from "./timing.js";

export interface Conversation {
  readonly modelIdleTimeoutMs?: number;
  readonly greeting: string;
  readonly revision: () => string;
  readonly clock: () => string;
  readonly pickedUp?: Effect.Effect<unknown, CallRefused>;
  readonly prompt: (
    turn: typeof Turn.Type,
    clock: string,
    notes: readonly string[],
    reason: RecallReason,
    history: History
  ) => Prompt;
}

const hasWords = (text: string) => /[^.!?\s]/u.test(text);

type Input = typeof Transcript.Type | "greetingDone";

const openingTurn = () => {
  const finals: string[] = [];
  let greetingActive = true;
  let callerActive = false;

  const accept = (input: Input): typeof Transcript.Type | undefined => {
    if (input === "greetingDone") {
      greetingActive = false;
    } else if (!greetingActive && !callerActive) {
      return input;
    } else {
      callerActive = input.event !== "final";

      if (!callerActive && hasWords(input.text)) {
        finals.push(input.text);
      }
    }

    if (greetingActive || callerActive || !finals.length) {
      return undefined;
    }

    return { event: "final", text: finals.splice(0).join(" ") };
  };

  return {
    accept,
    clear: () => {
      finals.length = 0;
    },
  };
};

export const converse = Effect.fn("Voice.converse")(
  function* converse(session: VoiceSession, options: Conversation) {
    const { modelIdleTimeoutMs = 15_000 } = options;

    if (!validTimeoutMs(modelIdleTimeoutMs)) {
      return yield* new CallRefused({ reason: "invalid" });
    }

    const model = yield* LlmProvider;
    const recognition = yield* SttProvider;
    const synthesis = yield* TtsProvider;

    const timing = Option.getOrUndefined(
      yield* Effect.serviceOption(VoiceTiming)
    );

    const recognitionTiming = timing?.recognition();

    const history: HistoryEntry[] = [];
    const opening = openingTurn();
    let pending: ReplyText | undefined;

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        history.length = 0;
        opening.clear();
        pending = undefined;
      })
    );

    const generation = yield* FiberHandle.make<
      unknown,
      CallRefused | ReplyRefused
    >();

    const commit = Effect.fnUntraced(function* commit(
      id: number,
      turn: typeof Turn.Type
    ) {
      yield* session.commit(id, turn);
      history.push(Object.freeze({ role: "user", content: turn.text }));
    });

    const failedStream =
      (id: number, source: "model" | "synthesis") =>
      (cause: Cause.Cause<CallRefused>) => {
        if (
          Cause.hasInterruptsOnly(cause) &&
          (session.status().phase === "closed" ||
            Option.exists(
              session.lastOutcome(),
              (outcome) => outcome.replyId === id
            ))
        ) {
          return Stream.failCause(cause);
        }

        const error = Option.getOrUndefined(Cause.findErrorOption(cause));

        return Stream.fail(
          new CallRefused({
            reason: error?.reason === "model" ? "model" : source,
            errorType: replyErrorType(cause),
          })
        );
      };

    const speak = Effect.fn("Voice.speak")(function* speak(
      reply: ReplyText,
      chunks: Stream.Stream<string, CallRefused>
    ) {
      const { id } = reply;
      const router = tagRouter(session.profiles.tts.model);
      const cues: (typeof Expression.Type)[] = [];

      const text = chunks.pipe(
        Stream.map((chunk) => {
          const routed = router.push(chunk);
          reply.captions += routed.captions;
          cues.push(...routed.expressions);

          return routed.speech;
        }),
        Stream.concat(
          Stream.fromEffect(
            Effect.sync(() => {
              const end = router.finish();
              reply.captions += end.captions;

              return end.speech;
            })
          )
        ),
        Stream.filter((chunk) => chunk.length > 0),
        Stream.tap(() =>
          Effect.sync(() => {
            timing?.ttsFirstText(id);
          })
        )
      );

      let received = false;
      yield* Stream.suspend(() =>
        synthesis.synthesize(session.profiles.tts, text)
      ).pipe(
        Stream.provideService(TimingReply, id),
        Stream.catchCause(failedStream(id, "synthesis")),
        Stream.runForEach(({ audio, sampleRate, channels, words }) => {
          if (!received) {
            received = true;
            timing?.ttsFirstAudio(id);
          }

          for (const word of words) {
            reply.words.push({ ...word });
          }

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
      chunks: Stream.Stream<string, CallRefused>,
      eager: boolean
    ) {
      pending = { id, captions: "", words: [] };
      timing?.ttsEager(id, eager);

      yield* FiberHandle.run(
        generation,
        speak(pending, chunks).pipe(
          Effect.catchTags({
            CallRefused: (error) =>
              session.fail(
                id,
                error.reason === "model" ? "model" : "synthesis",
                error.errorType ?? "CallRefused"
              ),
            ReplyRefused: () => session.fail(id, "synthesis", "ReplyRefused"),
          })
        )
      );
    });

    const start = Effect.fnUntraced(function* start(
      turn: typeof Turn.Type,
      final: boolean
    ) {
      const outcome = session.lastOutcome();

      if (pending && Option.isSome(outcome)) {
        const content = heardText(pending, outcome.value);

        if (content) {
          history.push(Object.freeze({ role: "assistant", content }));
        }
      }

      const id = yield* session.prepare(turn);
      const recall = yield* session.recallResult(turn);

      const prior = Redacted.make(Object.freeze([...history]));
      const clock = options.clock();

      const eager = !final;

      if (final) {
        yield* commit(id, turn);
      }

      yield* generate(
        id,
        Stream.unwrap(
          Effect.gen(function* request() {
            const modelTiming = timing?.model(id, eager);

            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                modelTiming?.finish();
                Redacted.wipeUnsafe(prior);
              })
            );

            const prompt = options.prompt(
              turn,
              clock,
              "value" in recall ? recall.value.notes : [],
              recall.reason,
              prior
            );

            yield* Effect.addFinalizer(() =>
              Effect.sync(() => Redacted.wipeUnsafe(prompt.messages))
            );

            modelTiming?.request();

            return model.generate(prompt).pipe(
              Stream.tap((chunk) =>
                chunk.length > 0
                  ? Effect.sync(() => {
                      modelTiming?.firstWord();
                    })
                  : Effect.void
              )
            );
          })
        ).pipe(
          Stream.filter((chunk) => chunk.length > 0),
          Stream.catchCause(failedStream(id, "model")),
          Stream.timeoutOrElse({
            duration: modelIdleTimeoutMs,
            orElse: () =>
              Stream.fail(
                new CallRefused({
                  reason: "model",
                  errorType: "TimeoutException",
                })
              ),
          })
        ),
        eager
      );
    });

    const handle = Effect.fnUntraced(function* handle(input: Input) {
      const { phase, replyId } = session.status();
      const transcript = opening.accept(input);

      if (phase === "closed" || !transcript) {
        return;
      }

      const { event, text } = transcript;
      const turn = { text, revision: options.revision() };

      if (event === "resumed" || phase === "speaking") {
        yield* session.interrupt(replyId);
        yield* FiberHandle.clear(generation);
      }

      if (!hasWords(text)) {
        return;
      }

      if (event === "interim" || event === "resumed") {
        yield* session.prewarm(turn);

        return;
      }

      if (phase === "prepared") {
        if (event === "final") {
          const committed = yield* commit(replyId, turn).pipe(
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

    const pickedUp = options.pickedUp
      ? yield* Deferred.make<unknown, CallRefused>()
      : undefined;

    if (options.pickedUp && pickedUp) {
      yield* options.pickedUp.pipe(
        Effect.exit,
        Effect.flatMap((exit) => Deferred.done(pickedUp, exit)),
        Effect.forkScoped
      );
    }

    const waitPickedUp = pickedUp ? Deferred.await(pickedUp) : undefined;

    const greeting = yield* session.startGreeting(waitPickedUp);
    yield* generate(greeting, Stream.succeed(options.greeting), false);

    const recognized = waitPickedUp
      ? Stream.fromEffect(waitPickedUp).pipe(
          Stream.flatMap(() => recognition.listen(session.profiles.stt))
        )
      : recognition.listen(session.profiles.stt);

    const listen = recognized.pipe(
      Stream.tap((transcript) =>
        Effect.sync(() => {
          recognitionTiming?.observe(transcript);
        })
      ),
      Stream.merge(
        Stream.fromEffect(
          Effect.as(session.greetingDone, "greetingDone" as const)
        ),
        {
          haltStrategy: "left",
        }
      ),
      Stream.runForEach(handle)
    );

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
