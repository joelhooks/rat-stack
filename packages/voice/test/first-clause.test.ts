import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import type { Cause } from "effect";

import {
  findFirstClauseCut,
  firstClauseTokenizer,
  hasSpokenWords,
  hasUnclosedBracket,
  spokenClauseText,
} from "../src/first-clause.js";
import { heardText } from "../src/history.js";
import { lipLine } from "../src/lip-line.js";
import { elevenLabs } from "../src/livekit.js";
import { clockRewound } from "../src/speech-words.js";
import { config } from "./fixture.js";
import { readPacket } from "./lip-packet.js";
import { speechWire } from "./wire.js";

const openObserved = Effect.fnUntraced(function* openObserved() {
  const stream = firstClauseTokenizer().stream();
  const tokens: string[] = [];

  const reader = yield* Stream.fromAsyncIterable(
    stream,
    (error) => new Error(String(error))
  ).pipe(
    Stream.runForEach((item) =>
      Effect.sync(() => {
        tokens.push(item.token);
      })
    ),
    Effect.forkScoped
  );

  const settle = Effect.promise(() => Promise.resolve()).pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.repeat({ times: 6 })
  );

  const finish = Effect.gen(function* finish() {
    stream.endInput();
    yield* Fiber.join(reader);

    return tokens;
  });

  return { stream, tokens, settle, finish };
});

it.live(
  "flushes only the first piece early at a clause boundary once minimum spoken length is met",
  () =>
    Effect.gen(function* firstClauseOnly() {
      const { stream, tokens, settle, finish } = yield* openObserved();

      stream.pushText("Well, ");
      yield* settle;
      expect(tokens).toEqual([]);

      stream.pushText("that makes total sense,");
      yield* settle;
      expect(tokens).toEqual(["Well, that makes total sense,"]);

      stream.pushText(" and honestly, even with another comma, ");
      yield* settle;
      expect(tokens).toEqual(["Well, that makes total sense,"]);

      stream.pushText("we keep the whole rest of the sentence together. ");
      yield* settle;
      expect(tokens).toEqual(["Well, that makes total sense,"]);

      stream.pushText("Second sentence has a long opening clause, ");
      yield* settle;
      expect(tokens).toEqual([
        "Well, that makes total sense,",
        "and honestly, even with another comma, we keep the whole rest of the sentence together.",
      ]);

      stream.pushText("and it still waits for sentence end.");

      expect(yield* finish).toEqual([
        "Well, that makes total sense,",
        "and honestly, even with another comma, we keep the whole rest of the sentence together.",
        "Second sentence has a long opening clause, and it still waits for sentence end.",
      ]);
    })
);

it("supports semicolon, colon, em-dash, and spaced hyphen clause boundaries without splitting inside compounds or numbers", () => {
  expect(findFirstClauseCut("I paid 1,")).toBe(-1);
  expect(findFirstClauseCut("We spent 1,000 dollars on this")).toBe(-1);
  expect(findFirstClauseCut("Check https://ratstack.sh right now")).toBe(-1);
  expect(findFirstClauseCut("Meet me at 3:30 sharp today")).toBe(-1);
  expect(findFirstClauseCut("Our real-time self-hosted voice stack")).toBe(-1);
  expect(findFirstClauseCut("Hey Dr. Smith, how are you")).toBe(-1);
  expect(findFirstClauseCut("Running eleven_v4.6 right now")).toBe(-1);
  expect(findFirstClauseCut("Wait... what happened")).toBe(-1);

  expect(
    findFirstClauseCut("Here is the real deal; everything stays smooth.")
  ).toBe("Here is the real deal;".length);

  expect(
    findFirstClauseCut("Here is the short answer: we flush early once.")
  ).toBe("Here is the short answer:".length);

  expect(
    findFirstClauseCut("Look, that is the whole bottleneck—waiting forever.")
  ).toBe("Look, that is the whole bottleneck—".length);

  expect(
    findFirstClauseCut("Look, that is the whole bottleneck - waiting now.")
  ).toBe("Look, that is the whole bottleneck -".length);

  expect(
    findFirstClauseCut("Well, I was thinking about that... and then yes.")
  ).toBe("Well, I was thinking about that...".length);
});

it.live(
  "holds short first sentences under the unified minimum until a later boundary meets it and flushes short whole replies at endInput",
  () =>
    Effect.gen(function* shortFirstSentences() {
      const yeah = yield* openObserved();
      yeah.stream.pushText("Yeah. ");
      yield* yeah.settle;
      expect(yeah.tokens).toEqual([]);
      yeah.stream.pushText("I hear you loud and clear, ");
      yield* yeah.settle;
      expect(yeah.tokens).toEqual(["Yeah. I hear you loud and clear,"]);
      yeah.stream.pushText("and this line sounds way better than yesterday.");
      expect(yield* yeah.finish).toEqual([
        "Yeah. I hear you loud and clear,",
        "and this line sounds way better than yesterday.",
      ]);

      const ohRight = yield* openObserved();
      ohRight.stream.pushText("Oh. ");
      yield* ohRight.settle;
      expect(ohRight.tokens).toEqual([]);
      ohRight.stream.pushText("Right. ");
      yield* ohRight.settle;
      expect(ohRight.tokens).toEqual([]);
      ohRight.stream.pushText("That one is still waiting for the other desk, ");
      yield* ohRight.settle;
      expect(ohRight.tokens).toEqual([
        "Oh. Right. That one is still waiting for the other desk,",
      ]);
      ohRight.stream.pushText("so give it a minute.");
      expect(yield* ohRight.finish).toEqual([
        "Oh. Right. That one is still waiting for the other desk,",
        "so give it a minute.",
      ]);

      const laughsNo = yield* openObserved();
      laughsNo.stream.pushText("[laughs] No. ");
      yield* laughsNo.settle;
      expect(laughsNo.tokens).toEqual([]);
      laughsNo.stream.pushText("That is not what I meant at all, ");
      yield* laughsNo.settle;
      expect(laughsNo.tokens).toEqual([
        "[laughs] No. That is not what I meant at all,",
      ]);
      laughsNo.stream.pushText("and you know it.");
      expect(yield* laughsNo.finish).toEqual([
        "[laughs] No. That is not what I meant at all,",
        "and you know it.",
      ]);

      const shortOnly = yield* openObserved();
      shortOnly.stream.pushText("No.");
      yield* shortOnly.settle;
      expect(shortOnly.tokens).toEqual([]);
      expect(yield* shortOnly.finish).toEqual(["No."]);
    })
);

it.live(
  "preserves bracket tags with internal sentence punctuation in later sentences handed to blingfire",
  () =>
    Effect.gen(function* tailBracketCarry() {
      const stream = yield* openObserved();
      stream.stream.pushText(
        "Yeah, that makes total sense, and honestly [pause. Wait a second] we should keep going. Third sentence here."
      );
      expect(yield* stream.finish).toEqual([
        "Yeah, that makes total sense,",
        "and honestly [pause. Wait a second] we should keep going.",
        "Third sentence here.",
      ]);
    })
);

it.live(
  "never splits bracket tags or flushes bare bracket tags without accompanying spoken words",
  () =>
    Effect.gen(function* bracketTagGuards() {
      expect(hasUnclosedBracket("Wait [lau")).toBe(true);
      expect(hasUnclosedBracket("Wait [laughs]")).toBe(false);
      expect(hasSpokenWords("[laughs]")).toBe(false);
      expect(hasSpokenWords("[laughs],")).toBe(false);
      expect(hasSpokenWords("[laughs].")).toBe(false);
      expect(hasSpokenWords("[laughs] Yeah.")).toBe(true);
      expect(spokenClauseText("[clears throat] Yeah,")).toBe("Yeah,");

      const bare = yield* openObserved();
      bare.stream.pushText("[laughs]");
      yield* bare.settle;
      expect(bare.tokens).toEqual([]);
      bare.stream.pushText(", ");
      yield* bare.settle;
      expect(bare.tokens).toEqual([]);
      bare.stream.pushText("Yeah, ");
      yield* bare.settle;
      expect(bare.tokens).toEqual([]);
      bare.stream.pushText("that makes total sense, and we should ship it.");
      yield* bare.settle;
      expect(bare.tokens).toEqual(["[laughs], Yeah, that makes total sense,"]);
      expect(yield* bare.finish).toEqual([
        "[laughs], Yeah, that makes total sense,",
        "and we should ship it.",
      ]);

      const splitChunk = yield* openObserved();
      splitChunk.stream.pushText("Wait [lau");
      yield* splitChunk.settle;
      expect(splitChunk.tokens).toEqual([]);
      splitChunk.stream.pushText("ghs], ");
      yield* splitChunk.settle;
      expect(splitChunk.tokens).toEqual([]);
      splitChunk.stream.pushText("let me check that right now, ");
      yield* splitChunk.settle;
      expect(splitChunk.tokens).toEqual([
        "Wait [laughs], let me check that right now,",
      ]);
      splitChunk.stream.pushText("and I will tell you.");
      expect(yield* splitChunk.finish).toEqual([
        "Wait [laughs], let me check that right now,",
        "and I will tell you.",
      ]);

      const midTag = yield* openObserved();
      midTag.stream.pushText("Wait [chuckles], ");
      yield* midTag.settle;
      expect(midTag.tokens).toEqual([]);
      midTag.stream.pushText("let me check that, ");
      yield* midTag.settle;
      expect(midTag.tokens).toEqual(["Wait [chuckles], let me check that,"]);
      midTag.stream.pushText("one sec.");
      expect(yield* midTag.finish).toEqual([
        "Wait [chuckles], let me check that,",
        "one sec.",
      ]);

      const sighs = yield* openObserved();
      sighs.stream.pushText("[sighs] Look, ");
      yield* sighs.settle;
      expect(sighs.tokens).toEqual([]);
      sighs.stream.pushText("here is the thing, ");
      yield* sighs.settle;
      expect(sighs.tokens).toEqual(["[sighs] Look, here is the thing,"]);
      sighs.stream.pushText("it is actually pretty simple.");
      expect(yield* sighs.finish).toEqual([
        "[sighs] Look, here is the thing,",
        "it is actually pretty simple.",
      ]);

      const multiWordTag = yield* openObserved();
      multiWordTag.stream.pushText("[clears ");
      yield* multiWordTag.settle;
      expect(multiWordTag.tokens).toEqual([]);
      multiWordTag.stream.pushText("throat] Yeah, ");
      yield* multiWordTag.settle;
      expect(multiWordTag.tokens).toEqual([]);
      multiWordTag.stream.pushText("that is totally fine, let us roll.");
      yield* multiWordTag.settle;
      expect(multiWordTag.tokens).toEqual([
        "[clears throat] Yeah, that is totally fine,",
      ]);
      expect(yield* multiWordTag.finish).toEqual([
        "[clears throat] Yeah, that is totally fine,",
        "let us roll.",
      ]);

      const commaInsideTag = yield* openObserved();
      commaInsideTag.stream.pushText("[clears throat, pauses] Alright, ");
      yield* commaInsideTag.settle;
      expect(commaInsideTag.tokens).toEqual([]);
      commaInsideTag.stream.pushText("let us check the logs, ");
      yield* commaInsideTag.settle;
      expect(commaInsideTag.tokens).toEqual([
        "[clears throat, pauses] Alright, let us check the logs,",
      ]);
      expect(yield* commaInsideTag.finish).toEqual([
        "[clears throat, pauses] Alright, let us check the logs,",
      ]);

      const bareSentenceDot = yield* openObserved();
      bareSentenceDot.stream.pushText("[laughs]. Next sentence here.");
      expect(yield* bareSentenceDot.finish).toEqual([
        "[laughs]. Next sentence here.",
      ]);

      const splitAcrossBoundary = yield* openObserved();
      splitAcrossBoundary.stream.pushText("Yeah, that makes total sense, [lau");
      yield* splitAcrossBoundary.settle;
      expect(splitAcrossBoundary.tokens).toEqual([
        "Yeah, that makes total sense,",
      ]);
      splitAcrossBoundary.stream.pushText("ghs] and honestly I love it.");
      expect(yield* splitAcrossBoundary.finish).toEqual([
        "Yeah, that makes total sense,",
        "[laughs] and honestly I love it.",
      ]);
    })
);

it.live(
  "streams the first clause to ElevenLabs before later chunks arrive and keeps word clocks, lip cues, and cut history continuous",
  () =>
    Effect.gen(function* wireFirstClause() {
      const wire = yield* speechWire;
      const firstFlushed = yield* Deferred.make<string>();
      const chunks = yield* Queue.unbounded<string, Cause.Done>();

      wire.streamDialogueOnFlush((text) => {
        Deferred.doneUnsafe(firstFlushed, Effect.succeed(text));
      });

      const synthesis = yield* elevenLabs(wire.options)
        .synthesize(config.tts, Stream.fromQueue(chunks))
        .pipe(Stream.runCollect, Effect.forkScoped);

      yield* wire.synthesisConnected;
      yield* Queue.offer(chunks, "[laughs] Yeah, ");
      yield* Queue.offer(chunks, "that makes total sense, ");

      const earlyText = yield* Deferred.await(firstFlushed).pipe(
        Effect.timeout(2000)
      );

      expect(earlyText).toBe("[laughs] Yeah, that makes total sense,");

      yield* Queue.offer(
        chunks,
        "and honestly, even with another comma, we keep it smooth. "
      );
      yield* Queue.offer(
        chunks,
        "Second sentence has its own comma, and still stays whole."
      );
      yield* Queue.end(chunks);

      const frames = yield* Fiber.join(synthesis);

      expect(wire.flushedInputs).toEqual([
        "[laughs] Yeah, that makes total sense,",
        "and honestly, even with another comma, we keep it smooth.",
        "Second sentence has its own comma, and still stays whole.",
      ]);

      const words = frames.flatMap((frame) => frame.words);
      expect(words.length).toBeGreaterThan(10);

      let latest = 0;

      for (const word of words) {
        expect(word.startTime).toBeDefined();
        expect(word.endTime).toBeDefined();

        if (word.startTime !== undefined && word.endTime !== undefined) {
          expect(clockRewound(latest, word.startTime)).toBe(false);
          expect(word.endTime).toBeGreaterThanOrEqual(word.startTime);
          latest = Math.max(latest, word.startTime);
        }
      }

      const packets = [...lipLine().messages([...frames, null], "peer")].map(
        readPacket
      );

      const cues = packets.flatMap((packet) => packet.words ?? []);
      expect(cues.length).toBeGreaterThan(10);
      expect(packets.at(-1)?.end).toBe(1);

      const totalMs = Math.max(
        ...words.map((word) => (word.endTime ?? 0) * 1000)
      );

      const captions =
        "Yeah, that makes total sense, and honestly, even with another comma, we keep it smooth. Second sentence has its own comma, and still stays whole.";

      const heardAt = (fraction: number) =>
        heardText(
          { id: 1, captions, words },
          {
            replyId: 1,
            outcome: fraction >= 1 ? "finished" : "cut",
            playedMs: totalMs * fraction,
          }
        );

      const q1 = heardAt(0.25);
      const q2 = heardAt(0.5);
      const q3 = heardAt(0.75);
      const q4 = heardAt(1);

      expect(q1.length).toBeGreaterThan(0);
      expect(q2.length).toBeGreaterThan(q1.length);
      expect(q3.length).toBeGreaterThan(q2.length);
      expect(q4).toBe(captions);
    })
);
