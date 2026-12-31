import { expect, it } from "@effect/vitest";
import { AudioSource } from "@livekit/rtc-node";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Queue,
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
} from "../src/index.js";
import { sourceTransport } from "../src/livekit-transport.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";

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

const setup = Effect.fnUntraced(function* setup(
  answer: (text: string) => Stream.Stream<string, CallRefused>,
  output: readonly (typeof AudioFrame.Type)[] = [{ ...batch(1), words: [] }],
  speech?: Effect.Success<typeof TtsProvider>
) {
  const listening = yield* Queue.unbounded<number>();

  const studio = recordingStudio({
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
    prompt: (current, clock, notes, reason) => {
      reasons.push(reason);

      return conversation.prompt(current, clock, notes);
    },
  }).pipe(
    Effect.updateService(TtsProvider, (provider) => speech ?? provider),
    Effect.provideService(SttProvider, {
      listen: () => Stream.fromQueue(input),
    }),
    Effect.provideService(LlmProvider, {
      generate: ({ tail }) => answer(tail.turn),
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
  expect(yield* heard).toBe(1);
  expect(session.status().phase).toBe("listening");

  return { say, session, worker, reasons, studio, heard };
});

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

        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);

            return span;
          },
        });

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
