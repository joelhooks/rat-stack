import { expect, it } from "@effect/vitest";
import { AudioSource } from "@livekit/rtc-node";
import { Authorize } from "@rat-stack/capability/authorize";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Logger,
  Option,
  Predicate,
  Queue,
  Redacted,
  Schema,
  Stream,
  Tracer,
} from "effect";
import { TestClock } from "effect/testing";

import type { AudioFrame, Transcript } from "../src/contracts.js";
import { converse } from "../src/conversation.js";
import {
  CallRefused,
  LlmProvider,
  ReplyRefused,
  SttProvider,
  TtsProvider,
  VoiceTransport,
  openCall,
  makePrompt,
  voiceCapabilities,
} from "../src/index.js";
import type { Prompt } from "../src/index.js";
import { sourceTransport } from "../src/livekit-transport.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";

const recordSpans = (spans: Tracer.NativeSpan[]) =>
  Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);

      return span;
    },
  });

const conversation = {
  greeting: "Ready.",
  revision: () => "1",
  clock: () => "now",
  prompt: makePrompt("Example", []),
};

it.effect(
  "a hang-up before the worker starts produces no greeting or error",
  () =>
    Effect.gen(function* stopped() {
      const studio = recordingStudio({ admitted: call });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      yield* session.close();
      yield* converse(session, conversation).pipe(Effect.provide(studio.layer));
      expect(studio.synthesized).toEqual([]);
    })
);

it.effect("rejects a zero model idle timeout before greeting", () =>
  Effect.gen(function* invalidModelTimeout() {
    const studio = recordingStudio({ admitted: call });

    const session = yield* openCall(call, config).pipe(
      Effect.provide(studio.layer)
    );

    const result = yield* converse(session, {
      ...conversation,
      modelIdleTimeoutMs: 0,
    }).pipe(
      Effect.provide(studio.layer),
      Effect.match({
        onSuccess: () => "accepted",
        onFailure: ({ reason }) => reason,
      })
    );

    expect(result).toBe("invalid");
    expect(studio.synthesized).toEqual([]);
  })
);

const setup = Effect.fnUntraced(function* setup(
  answer: (text: string, prompt: Prompt) => Stream.Stream<string, CallRefused>,
  output: readonly (typeof AudioFrame.Type)[] = [{ ...batch(1), words: [] }],
  speech?: Effect.Success<typeof TtsProvider>,
  greetingDrain?: Effect.Effect<void>
) {
  const listening = yield* Queue.unbounded<number>();

  const studio = recordingStudio({
    beforeDrained: (id) =>
      id === 1 ? (greetingDrain ?? Effect.void) : Effect.void,
    onOutput: (event, id) => {
      if (event === "listening") {
        Queue.offerUnsafe(listening, id);
      }
    },
    admitted: call,
    output,
    notes: ["example"],
  });

  const input = yield* Queue.unbounded<typeof Transcript.Type>();

  const session = yield* openCall(call, config).pipe(
    Effect.provide(studio.layer)
  );

  const reasons: string[] = [];

  const worker = yield* converse(session, {
    ...conversation,
    modelIdleTimeoutMs: 100,
    prompt: (current, clock, notes, reason, history) => {
      reasons.push(reason);

      return conversation.prompt(current, clock, notes, reason, history);
    },
  }).pipe(
    Effect.updateService(TtsProvider, (provider) => speech ?? provider),
    Effect.provideService(SttProvider, {
      listen: () => Stream.fromQueue(input),
    }),
    Effect.provideService(LlmProvider, {
      generate: (prompt) => answer(prompt.tail.turn, prompt),
    }),
    Effect.provide(studio.layer),
    Effect.forkScoped
  );

  const say = Effect.fnUntraced(function* say(
    event: typeof Transcript.Type.event,
    text: string
  ) {
    yield* Queue.offer(input, { event, text });
    yield* TestClock.adjust(1);
  });

  const heard = Queue.take(listening);

  if (!greetingDrain) {
    expect(yield* heard).toBe(1);
    expect(session.status().phase).toBe("listening");
  }

  return { say, session, worker, reasons, studio, heard };
});

for (const scenario of [
  "one final",
  "two finals",
  "still speaking",
  "hang-up",
]) {
  it.effect(
    `protects the greeting and preserves caller order with ${scenario}`,
    () =>
      Effect.gen(function* overlap() {
        const drain = yield* Deferred.make<boolean>();
        const requests: unknown[] = [];

        const { say, heard, session, studio, worker } = yield* setup(
          (_, prompt) => {
            requests.push(Redacted.value(prompt.messages));

            return Stream.succeed("Answer.");
          },
          undefined,
          undefined,
          Effect.asVoid(Deferred.await(drain))
        );

        yield* say("resumed", "");
        yield* say("eager", "Guess.");
        yield* say("final", "First.");

        if (scenario === "two finals") {
          yield* say("final", "Second.");
        }

        if (scenario === "still speaking") {
          yield* say("resumed", "");
          yield* say("interim", "Sec");
        }

        expect(session.status().phase).toBe("greeting");
        expect(studio.frames.map(({ replyId }) => replyId)).toEqual([1]);
        expect(requests).toEqual([]);

        if (scenario === "hang-up") {
          yield* session.close();
          yield* Fiber.join(worker);
          expect(requests).toEqual([]);
          expect(session.status().phase).toBe("closed");

          return;
        }

        yield* Deferred.succeed(drain, true);
        expect(yield* heard).toBe(1);

        if (scenario === "still speaking") {
          yield* say("eager", "Second guess.");
          expect(requests).toEqual([]);
          expect(session.status().phase).toBe("listening");
          yield* say("final", "Second.");
        }

        expect(yield* heard).toBe(2);
        yield* say("final", "Next.");
        expect(yield* heard).toBe(3);

        const first = [
          { role: "system", content: "Example" },
          { role: "assistant", content: "Ready." },
          {
            role: "user",
            content: scenario === "one final" ? "First." : "First. Second.",
          },
        ];

        expect(requests).toEqual([
          first,
          [
            ...first,
            { role: "assistant", content: "Answer." },
            { role: "user", content: "Next." },
          ],
        ]);
        expect(studio.cleared).toEqual([]);
        yield* session.close();
        yield* Fiber.join(worker);
      })
  );
}

for (const [name, startTime, endTime] of [
  ["backwards", 3.4, 3.304],
  ["negative", -0.1, 0.2],
  ["NaN", Number.NaN, 0.2],
  ["infinite", 0.1, Number.POSITIVE_INFINITY],
  ["negative infinite", Number.NEGATIVE_INFINITY, 0.2],
] as const) {
  it.effect(`keeps audio and later cues when a word time is ${name}`, () =>
    Effect.gen(function* alignment() {
      const frames = [
        [{ text: "Hi", startTime: 0, endTime: 0.1 }],
        [{ text: "[laughs", startTime, endTime }],
        [
          { text: "softly]", startTime: 0.2, endTime: 0.25 },
          { text: "yes", startTime: 0.25, endTime: 0.3 },
        ],
      ].map((words, index) => ({
        audio: new Uint8Array(3200).fill(index + 1),
        sampleRate: 16_000,
        channels: 1,
        words,
      }));

      const { say, session, studio, worker, heard } = yield* setup(
        () => Stream.succeed("Hi [laughs softly] yes."),
        frames
      );

      yield* say("final", "Hello.");
      expect(yield* heard).toBe(2);
      yield* TestClock.adjust(1);
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 2,
        outcome: "finished",
        playedMs: 300,
      });
      expect(
        studio.frames
          .filter(({ replyId }) => replyId === 2)
          .map(({ audio }) => audio[0])
      ).toEqual([1, 2, 3]);

      const packets = studio.lips
        .filter(({ replyId }) => replyId === 2)
        .map(({ packet }) => readPacket(packet));

      expect(packets.flatMap(({ words }) => words ?? [])).toEqual([
        [0, 100, expect.arrayContaining([expect.any(Array)])],
        [200, 250, []],
        [250, 300, expect.arrayContaining([expect.any(Array)])],
      ]);
      expect(packets.at(-1)?.end).toBe(1);
      yield* session.close();
      yield* Fiber.join(worker);
    })
  );
}

it.effect(
  "a changed final replaces speculative output, carries its recall reason and releases only its own cues",
  () =>
    Effect.gen(function* changed() {
      const { say, session, worker, reasons, studio, heard } = yield* setup(
        (text) =>
          text === "Early"
            ? Stream.succeed("No [sighs]")
            : Stream.make("Yes [Lau", "ghs] [$5] [unfinished")
      );

      yield* say("interim", "Early");
      yield* TestClock.adjust(25);
      yield* say("eager", "Early");
      expect(session.status().phase).toBe("prepared");
      expect(studio.frames.map(({ replyId }) => replyId)).toEqual([1]);
      yield* say("final", "Different");
      expect(yield* heard).toBe(2);
      expect(yield* heard).toBe(3);
      expect(studio.frames.map(({ replyId }) => replyId)).toEqual([1, 3]);
      expect(reasons).toEqual(["hit", "not-started"]);
      expect(studio.synthesized.at(-1)).toBe("Yes  [laughs]  [$5] [unfinished");
      expect(studio.affects.map(({ packet }) => packet.kind)).toContain(
        "laugh"
      );
      expect(studio.affects.map(({ packet }) => packet.kind)).not.toContain(
        "sigh"
      );
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "barge-in cancels the live model stream even when no new answer follows",
  () =>
    Effect.gen(function* interrupted() {
      const stopped = yield* Deferred.make<boolean>();

      const { say, session, worker } = yield* setup(() =>
        Stream.never.pipe(Stream.ensuring(Deferred.succeed(stopped, true)))
      );

      yield* say("final", "Question");
      expect(session.status().phase).toBe("speaking");
      expect(Deferred.isDoneUnsafe(stopped)).toBe(false);
      yield* say("resumed", "");
      expect(session.status().phase).toBe("listening");
      expect(Deferred.isDoneUnsafe(stopped)).toBe(true);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        replyId: 2,
        outcome: "cut",
        playedMs: 0,
      });
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "a self-interrupted model fails its reply and keeps the caller turn",
  () =>
    Effect.gen(function* selfInterrupt() {
      const requests: unknown[] = [];

      const { say, session, worker, studio, heard } = yield* setup(
        (text, prompt) => {
          requests.push(Redacted.value(prompt.messages));

          return text === "First"
            ? Stream.fromEffect(Effect.interrupt)
            : Stream.succeed("OK.");
        }
      );

      yield* say("final", "First");
      expect(yield* heard).toBe(2);
      expect(session.status().phase).toBe("listening");
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 2,
        outcome: "failed",
        reason: "model",
        errorType: "Interrupt",
        playedMs: 0,
      });
      yield* say("final", "Second");
      expect(yield* heard).toBe(3);
      expect(requests.at(-1)).toEqual([
        { role: "system", content: "Example" },
        { role: "assistant", content: "Ready." },
        { role: "user", content: "First" },
        { role: "user", content: "Second" },
      ]);
      expect(studio.synthesized).toEqual(["Ready.", "OK."]);
      expect(Option.getOrThrow(session.lastOutcome()).outcome).toBe("finished");
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect("a model interrupt after first sound clears audio and lip cues", () =>
  Effect.gen(function* audibleInterrupt() {
    const { say, session, worker, studio, heard } = yield* setup(
      () =>
        Stream.concat(
          Stream.succeed("One."),
          Stream.fromEffect(Effect.delay(Effect.interrupt, 20))
        ),
      [],
      TtsProvider.of({
        synthesize: (_, text) =>
          text.pipe(Stream.map(() => ({ ...batch(1), words: [] }))),
      })
    );

    yield* say("final", "First");
    yield* TestClock.adjust(20);
    expect(yield* heard).toBe(2);
    expect(Option.getOrThrow(session.lastOutcome())).toEqual({
      replyId: 2,
      outcome: "failed",
      reason: "model",
      errorType: "Interrupt",
      playedMs: 20,
    });
    expect(studio.cleared).toEqual([2]);
    expect(studio.dropped).toEqual([2]);
    yield* session.close();
    yield* Fiber.join(worker);
  })
);

it.effect(
  "closing during a pending model request cuts it without a failure",
  () =>
    Effect.gen(function* closing() {
      const { say, session, worker } = yield* setup(() => Stream.never);
      yield* say("final", "First");
      expect(session.status().phase).toBe("speaking");
      yield* session.close();
      yield* Fiber.join(worker);
      expect(session.status().phase).toBe("closed");
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 2,
        outcome: "cut",
        playedMs: 0,
      });
    })
);

it.effect(
  "a model failure releases the failed reply, keeps listening and answers the next turn",
  () =>
    Effect.gen(function* recovery() {
      const { say, session, worker, studio, heard } = yield* setup((text) =>
        text === "First"
          ? Stream.fail(new CallRefused({ reason: "invalid" }))
          : Stream.succeed("OK.")
      );

      yield* say("final", "First");
      expect(yield* heard).toBe(2);
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 2,
        outcome: "failed",
        reason: "model",
        errorType: "CallRefused",
        playedMs: 0,
      });
      expect(session.status().phase).toBe("listening");
      yield* say("final", "Second");
      expect(yield* heard).toBe(3);
      expect(studio.synthesized).toEqual(["Ready.", "OK."]);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        replyId: 3,
        outcome: "finished",
      });
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect("empty chunks every 50 ms do not reset the model idle timeout", () =>
  Effect.gen(function* emptyChunks() {
    const { say, session, worker } = yield* setup(() =>
      Stream.fromEffectRepeat(Effect.delay(Effect.succeed(""), 50))
    );

    yield* say("final", "First");
    yield* TestClock.adjust(98);
    expect(session.status().phase).toBe("speaking");
    yield* TestClock.adjust(1);
    expect(session.status().phase).toBe("listening");
    expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
      outcome: "failed",
      reason: "model",
      playedMs: 0,
    });
    yield* session.close();
    yield* Fiber.join(worker);
  })
);

for (const stall of ["before the first token", "after speech starts"]) {
  it.effect(
    `a model stall ${stall} releases the reply and the next turn finishes`,
    () =>
      Effect.gen(function* stalled() {
        const stopped = yield* Deferred.make<boolean>();
        const partial = stall === "after speech starts";

        const silent = Stream.never.pipe(
          Stream.ensuring(Deferred.succeed(stopped, true))
        );

        const { say, session, worker, studio } = yield* setup(
          (text) => {
            if (text === "First") {
              return partial
                ? Stream.concat(Stream.succeed("One."), silent)
                : silent;
            }

            const chunk = Stream.fromEffect(
              Effect.delay(Effect.succeed("OK."), 70)
            );

            return Stream.concat(chunk, chunk);
          },
          [],
          TtsProvider.of({
            synthesize: (_, text) =>
              text.pipe(
                Stream.map(() => ({
                  ...batch(1),
                  audio: new Uint8Array(3200).fill(7),
                  words: [],
                }))
              ),
          })
        );

        yield* say("final", "First");
        yield* TestClock.adjust(98);
        expect(session.status().phase).toBe("speaking");

        const packets = () =>
          studio.lips.filter(({ replyId }) => replyId === 2);

        expect(packets()).toHaveLength(partial ? 1 : 0);
        yield* TestClock.adjust(2);
        expect(session.status().phase).toBe("listening");
        expect(Deferred.isDoneUnsafe(stopped)).toBe(true);
        expect(Option.getOrThrow(session.lastOutcome())).toEqual({
          replyId: 2,
          outcome: "failed",
          reason: "model",
          errorType: "TimeoutException",
          playedMs: partial ? 100 : 0,
        });
        expect(studio.cleared).toEqual(partial ? [2] : []);
        expect(studio.dropped).toEqual(partial ? [2] : []);
        yield* say("final", "Second");
        yield* TestClock.adjust(1000);
        expect(Option.getOrThrow(session.lastOutcome())).toEqual({
          replyId: 3,
          outcome: "finished",
          playedMs: 200,
        });
        expect(studio.frames.map(({ replyId }) => replyId)).toEqual(
          partial ? [1, 2, 3, 3] : [1, 3, 3]
        );
        expect(packets()).toHaveLength(partial ? 1 : 0);
        expect(
          packets().some(({ packet }) => readPacket(packet).end === 1)
        ).toBe(false);
        yield* session.close();
        yield* Fiber.join(worker);
      })
  );
}

for (const fault of ["model", "synthesis", "host", "avatar"]) {
  const closing = fault === "host" || fault === "avatar";

  it.effect(
    closing
      ? `a stale final retries against the closed gate and preserves the ${fault} exit`
      : `a final arriving during an early ${fault} failure gets a fresh reply`,
    () =>
      Effect.gen(function* finalTurn() {
        const ready = yield* Deferred.make<boolean>();
        const answered = yield* Deferred.make<boolean>();
        const watcherInterrupted = yield* Deferred.make<boolean>();
        const started = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();
        const input = yield* Queue.unbounded<typeof Transcript.Type>();
        const spans: Tracer.NativeSpan[] = [];

        const tracer = recordSpans(spans);

        const studio = recordingStudio({
          admitted: call,
          output: [{ ...batch(1), words: [] }],
          onOutput: (event, id) => {
            if (event === "listening" && id === 1) {
              Deferred.doneUnsafe(ready, Effect.succeed(true));
            }

            if (event === "listening" && id === 3) {
              Deferred.doneUnsafe(answered, Effect.succeed(true));
            }

            if (event === "listening" && id === 2 && fault === "avatar") {
              throw new Error("Channel closed");
            }
          },
        });

        const session = yield* openCall(call, config).pipe(
          Effect.provide(studio.layer)
        );

        const stopped = closing
          ? Deferred.await(watcherInterrupted).pipe(
              Effect.onInterrupt(() =>
                Deferred.succeed(watcherInterrupted, true)
              ),
              Effect.andThen(session.stopped)
            )
          : session.stopped;

        let requests = 0;

        const worker = yield* converse(
          { ...session, stopped },
          conversation
        ).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provideService(LlmProvider, {
            generate: () => {
              requests += 1;

              if (requests > 1) {
                return Stream.succeed("OK.");
              }

              return Stream.fromEffect(
                Deferred.await(release).pipe(
                  Effect.andThen(
                    fault === "synthesis"
                      ? Effect.succeed("")
                      : Effect.fail(new CallRefused({ reason: "invalid" }))
                  )
                )
              ).pipe(Stream.onStart(Deferred.succeed(started, true)));
            },
          }),
          Effect.provide(studio.layer),
          Effect.withTracer(tracer),
          Effect.exit,
          Effect.forkScoped
        );

        yield* Deferred.await(ready);
        yield* Queue.offer(input, { event: "eager", text: turn.text });
        yield* Deferred.await(started);
        yield* TestClock.adjust(1);
        expect(session.status().phase).toBe("prepared");

        yield* fault === "host"
          ? Effect.asVoid(Effect.forkScoped(session.close()))
          : Effect.asVoid(Deferred.succeed(release, true));

        yield* Queue.offer(input, { event: "final", text: turn.text });
        yield* Effect.raceFirst(Deferred.await(answered), Fiber.await(worker));

        const refusals = spans.flatMap(({ name, status }) => {
          if (
            !Predicate.isTagged(status, "Ended") ||
            !Exit.isFailure(status.exit)
          ) {
            return [];
          }

          const refusal = Cause.squash(status.exit.cause);

          return Schema.is(ReplyRefused)(refusal) ||
            Schema.is(CallRefused)(refusal)
            ? [[name, refusal.reason]]
            : [];
        });

        expect(refusals).toContainEqual(["Voice.commit", "stale"]);

        if (closing) {
          expect(refusals).toContainEqual(["Voice.prepare", "closed"]);
          expect(session.status().phase).toBe("closed");
          expect(requests).toBe(1);
          const result = yield* Fiber.join(worker);
          expect(
            Exit.isFailure(result) ? Cause.squash(result.cause) : "clean"
          ).toEqual(
            fault === "host" ? "clean" : new CallRefused({ reason: "avatar" })
          );

          return;
        }

        expect(refusals).toContainEqual(["Voice.speak", fault]);
        expect(worker.pollUnsafe()).toBeUndefined();
        expect(requests).toBe(2);
        expect(session.status().phase).toBe("listening");
        expect(studio.frames.map(({ replyId }) => replyId)).toEqual([1, 3]);
        expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
          replyId: 3,
          outcome: "finished",
        });
        yield* session.close();
        expect(Exit.isSuccess(yield* Fiber.join(worker))).toBe(true);
      })
  );
}

for (const phase of ["listening", "thinking"]) {
  it.effect(
    `an avatar error during ${phase} closes only its call and reports the failure`,
    () =>
      Effect.gen(function* isolated() {
        const input = yield* Queue.unbounded<typeof Transcript.Type>();

        const loss = recordingStudio({
          admitted: call,
          output: [{ ...batch(1), words: [] }],
          onOutput: (kind) => {
            if (kind === phase) {
              throw new Error("Channel closed");
            }

            if (kind === "listening") {
              Queue.offerUnsafe(input, { event: "final", text: "Test." });
            }
          },
        });

        const other = recordingStudio({ admitted: call });

        const a = yield* openCall(call, config).pipe(
          Effect.provide(loss.layer)
        );

        const b = yield* openCall(call, config).pipe(
          Effect.provide(other.layer)
        );

        const refusal = yield* converse(a, conversation).pipe(
          Effect.provideService(SttProvider, {
            listen: () => Stream.fromQueue(input),
          }),
          Effect.provide(loss.layer),
          Effect.flip
        );

        expect(refusal.reason).toBe("avatar");
        expect((yield* Effect.flip(a.stopped)).reason).toBe("avatar");
        yield* b.skipGreeting();
        const id = yield* b.prepare(turn);
        yield* b.push(id, batch(1));
        yield* b.finish(id);
        yield* b.commit(id, turn);
        yield* TestClock.adjust(1);
        expect(a.status().phase).toBe("closed");
        expect(b.status().phase).toBe("listening");
        expect(other.frames).toHaveLength(1);
      })
  );
}

it.effect(
  "source transport times out an unresolved subscription at the configured limit",
  () =>
    Effect.gen(function* subscriptionDeadline() {
      const source = yield* Effect.acquireRelease(
        Effect.sync(() => new AudioSource(16_000, 1)),
        (audio) => Effect.promise(() => audio.close())
      );

      const transport = sourceTransport(
        source,
        Promise.race([]),
        () => true,
        () => Effect.succeed(true),
        100
      );

      const waiting = yield* transport
        .ready(1, batch(1))
        .pipe(Effect.flip, Effect.forkScoped);

      yield* TestClock.adjust(99);
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      expect(waiting.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(waiting)).reason).toBe("subscription-timeout");
    })
);

for (const result of ["cut", "failed"]) {
  it.live(
    `a ${result} reply subtracts unplayed audio and clears the native LiveKit queue`,
    () =>
      Effect.gen(function* cleared() {
        const source = yield* Effect.acquireRelease(
          Effect.sync(() => new AudioSource(16_000, 1, 1000)),
          (audio) => Effect.promise(() => audio.close())
        );

        const transport = sourceTransport(
          source,
          Promise.resolve(),
          () => true,
          () => Effect.succeed(true),
          1000
        );

        const submitted = yield* Deferred.make<boolean>();

        const studio = recordingStudio({});

        const session = yield* openCall(call, config).pipe(
          Effect.provideService(VoiceTransport, {
            ...transport,
            play: (id, frame) => {
              transport.play(id, frame);
              Deferred.doneUnsafe(submitted, Effect.succeed(true));
            },
          }),
          Effect.provide(studio.layer)
        );

        yield* session.skipGreeting();
        const id = yield* session.prepare(turn);
        yield* session.push(id, { ...batch(1), audio: new Uint8Array(16_000) });
        yield* session.commit(id, turn);
        yield* Deferred.await(submitted);
        yield* Effect.yieldNow;
        expect(source.queuedDuration).toBeGreaterThan(0);
        yield* result === "cut"
          ? session.interrupt(id)
          : Effect.asVoid(session.fail(id));
        expect(source.queuedDuration).toBe(0);
        const outcome = Option.getOrThrow(session.lastOutcome());
        expect(outcome.outcome).toBe(result);
        expect(session.status().phase).toBe("listening");
        expect(outcome.playedMs).toBeLessThan(500);
      })
  );
}

it.effect(
  "a different final replaces the eager draft and enters history exactly once",
  () =>
    Effect.gen(function* replacedDraft() {
      const requests: unknown[] = [];

      const { say, heard, session, worker } = yield* setup((text, prompt) => {
        requests.push(Redacted.value(prompt.messages));

        return Stream.succeed(text === "Early" ? "Discarded." : "Confirmed.");
      });

      yield* say("eager", "Early");
      yield* say("final", "Different");
      expect(yield* heard).toBe(2);
      expect(yield* heard).toBe(3);
      yield* say("final", "Next");
      expect(yield* heard).toBe(4);

      const opening = [
        { role: "system", content: "Example" },
        { role: "assistant", content: "Ready." },
      ];

      expect(requests).toEqual([
        [...opening, { role: "user", content: "Early" }],
        [...opening, { role: "user", content: "Different" }],
        [
          ...opening,
          { role: "user", content: "Different" },
          { role: "assistant", content: "Confirmed." },
          { role: "user", content: "Next" },
        ],
      ]);
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "keeps a final after a silent cut and commits a matching eager turn once",
  () =>
    Effect.gen(function* committed() {
      const requests: unknown[] = [];

      const { say, heard, session, worker } = yield* setup((text, prompt) => {
        requests.push(Redacted.value(prompt.messages));

        return text === "Quiet"
          ? Stream.never
          : Stream.make("Yes[lau", "ghs]indeed.");
      });

      yield* say("final", "Quiet");
      yield* say("resumed", "");
      expect(yield* heard).toBe(2);
      yield* say("eager", "Maybe");
      yield* say("final", "MAYBE");
      expect(yield* heard).toBe(3);
      yield* say("final", "More");
      expect(yield* heard).toBe(4);
      expect(requests).toHaveLength(3);
      expect(requests.at(-1)).toEqual([
        { role: "system", content: "Example" },
        { role: "assistant", content: "Ready." },
        { role: "user", content: "Quiet" },
        { role: "user", content: "MAYBE" },
        { role: "assistant", content: "Yes indeed." },
        { role: "user", content: "More" },
      ]);
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "a stalled stream contributes only words heard before the model failed",
  () =>
    Effect.gen(function* partial() {
      const requests: unknown[] = [];

      const { say, heard, session, worker } = yield* setup(
        (text, prompt) => {
          requests.push(Redacted.value(prompt.messages));

          return text === "First"
            ? Stream.concat(Stream.succeed("One two."), Stream.never)
            : Stream.succeed("OK.");
        },
        [],
        TtsProvider.of({
          synthesize: (_, text) =>
            text.pipe(
              Stream.map(() => ({
                ...batch(1),
                words: [
                  { text: "One", startTime: 0, endTime: 0.02 },
                  { text: "two.", startTime: 0.02, endTime: 0.04 },
                ],
              }))
            ),
        })
      );

      yield* say("final", "First");
      yield* TestClock.adjust(100);
      expect(yield* heard).toBe(2);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        outcome: "failed",
        playedMs: 20,
      });
      yield* say("final", "Next");
      expect(yield* heard).toBe(3);
      expect(requests.at(-1)).toEqual([
        { role: "system", content: "Example" },
        { role: "assistant", content: "Ready." },
        { role: "user", content: "First" },
        { role: "assistant", content: "One" },
        { role: "user", content: "Next" },
      ]);
      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "only allowlisted error types survive model and synthesis defects",
  () =>
    Effect.gen(function* errorTypes() {
      const secret = "PrivateTranscript";

      const tagged = Schema.TaggedStruct("HttpError", {
        message: Schema.String,
      });

      const unrecognized = Schema.TaggedStruct(secret, { name: Schema.String });

      const { say, session, worker, heard } = yield* setup(
        (text) => {
          if (text === "Tagged") {
            return Stream.die(tagged.make({ message: secret }));
          }

          if (text === "Unknown") {
            return Stream.die(unrecognized.make({ name: secret }));
          }

          const error = new Error(secret);
          error.name = secret;

          return Stream.die(error);
        },
        [],
        TtsProvider.of({
          synthesize: (_, text) =>
            text.pipe(
              Stream.map(() => {
                throw new RangeError(secret);
              })
            ),
        })
      );

      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 1,
        outcome: "failed",
        reason: "synthesis",
        errorType: "RangeError",
        playedMs: 0,
      });

      for (const [text, expected] of [
        ["Tagged", "HttpError"],
        ["Unknown", "Unknown"],
        ["Named", "Error"],
      ] as const) {
        yield* say("final", text);
        const replyId = yield* heard;
        expect(Option.getOrThrow(session.lastOutcome())).toEqual({
          replyId,
          outcome: "failed",
          reason: "model",
          errorType: expected,
          playedMs: 0,
        });
      }

      yield* session.close();
      yield* Fiber.join(worker);
    })
);

it.effect(
  "redacts prior messages from diagnostics and model failures and releases the request",
  () =>
    Effect.gen(function* privateHistory() {
      const prompts: Prompt[] = [];
      const spans: Tracer.NativeSpan[] = [];
      const snapshots: string[] = [];
      const logs: unknown[] = [];
      const sentinel = "PRIVATE_SENTINEL_123";

      const { say, session, worker, heard } = yield* setup((text, prompt) => {
        prompts.push(prompt);

        if (text === "Next") {
          snapshots.push(JSON.stringify(prompt));
          throw new TypeError(
            sentinel + JSON.stringify(Redacted.value(prompt.messages))
          );
        }

        return Stream.succeed("Hidden response");
      }).pipe(
        Effect.withTracer(recordSpans(spans)),
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))])
        )
      );

      yield* say("final", "Hidden question");
      expect(yield* heard).toBe(2);
      yield* say("final", "Next");
      expect(yield* heard).toBe(3);
      const [inspect, readStatus] = voiceCapabilities(session);

      const details = yield* Effect.all([
        inspect.handler({}),
        readStatus.handler({}),
      ]).pipe(Effect.provide(Authorize.allowAll));

      const failure = Option.getOrThrow(session.lastOutcome());
      expect(failure).toMatchObject({
        outcome: "failed",
        reason: "model",
        errorType: "TypeError",
        playedMs: 0,
      });
      expect(prompts.map(({ historyLength }) => historyLength)).toEqual([1, 3]);

      const errors = spans.flatMap(({ status }) =>
        Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
          ? [Cause.pretty(status.exit.cause)]
          : []
      );

      expect(errors.join(" ")).toContain("Call refused (model)");
      expect(snapshots).toHaveLength(1);

      const diagnostics = JSON.stringify([
        logs,
        snapshots,
        errors,
        details,
        failure,
        session.status(),
      ]);

      expect(diagnostics).not.toContain("Hidden");
      expect(diagnostics).not.toContain(sentinel);
      yield* session.close();
      yield* Fiber.join(worker);

      for (const prompt of prompts) {
        expect(() => Redacted.value(prompt.messages)).toThrow();
      }
    })
);
