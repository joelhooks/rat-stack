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
  "flushes only the first piece early at a clause boundary once minimum spoken length and 3 same-sentence words follow",
  () =>
    Effect.gen(function* firstClauseOnly() {
      const { stream, tokens, settle, finish } = yield* openObserved();

      stream.pushText("Well, ");
      yield* settle;
      expect(tokens).toEqual([]);

      stream.pushText("that makes total sense,");
      yield* settle;
      expect(tokens).toEqual([]);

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

it("supports semicolon, colon, em-dash, and spaced hyphen boundaries while guarding abbreviations, numbers, min chars, min words, and open tags", () => {
  expect(findFirstClauseCut("Oh, I see, and then")).toBe(-1);
  expect(findFirstClauseCut("Oh, I see, and then we go")).toBe(-1);
  expect(findFirstClauseCut("Oh, I see. Next")).toBe(-1);
  expect(findFirstClauseCut("The total cost came to 1,")).toBe(-1);
  expect(
    findFirstClauseCut("The total cost came to 1,000 dollars on this project")
  ).toBe(-1);
  expect(
    findFirstClauseCut("I talked to our friend Dr. Smith about it today.")
  ).toBe(-1);
  expect(findFirstClauseCut("Electroencephalogram report, ok right now")).toBe(
    -1
  );
  expect(
    findFirstClauseCut(
      "This is long enough already [clears throat, still typing words here"
    )
  ).toBe(-1);
  expect(findFirstClauseCut("Check https://ratstack.sh right now")).toBe(-1);
  expect(findFirstClauseCut("Meet me at 3:30 sharp today")).toBe(-1);
  expect(findFirstClauseCut("Our real-time self-hosted voice stack")).toBe(-1);
  expect(findFirstClauseCut("Running eleven_v4.6 right now")).toBe(-1);
  expect(findFirstClauseCut("Wait... what happened")).toBe(-1);

  expect(
    findFirstClauseCut("Here is the real deal; everything stays smooth.")
  ).toBe("Here is the real deal;".length);

  expect(
    findFirstClauseCut("Here is the short answer: we flush early once.")
  ).toBe("Here is the short answer:".length);

  expect(
    findFirstClauseCut(
      "Look, that is the whole bottleneck—waiting forever right now."
    )
  ).toBe("Look, that is the whole bottleneck—".length);

  expect(
    findFirstClauseCut(
      "Look, that is the whole bottleneck - waiting right now."
    )
  ).toBe("Look, that is the whole bottleneck -".length);

  expect(
    findFirstClauseCut("Well, I was thinking about that... and then yes.")
  ).toBe("Well, I was thinking about that...".length);

  expect(
    findFirstClauseCut(
      "Electroencephalogram report, definitely, looks good now."
    )
  ).toBe("Electroencephalogram report, definitely,".length);
});

it.live(
  "requires 3 same-sentence spoken words after a clause boundary so trailing vocatives stay attached to their sentence",
  () =>
    Effect.gen(function* sameSentenceLookahead() {
      for (const wholeSentence of [
        "That makes total sense to me, mate.",
        "That makes total sense to me, mate. [laughs]",
      ]) {
        const whole = yield* openObserved();
        whole.stream.pushText(wholeSentence);
        yield* whole.settle;
        expect(whole.tokens).toEqual([]);
        expect(yield* whole.finish).toEqual([wholeSentence]);

        const byChar = yield* openObserved();

        for (const char of wholeSentence) {
          byChar.stream.pushText(char);
        }

        yield* byChar.settle;
        expect(byChar.tokens).toEqual([]);
        expect(yield* byChar.finish).toEqual([wholeSentence]);
      }

      const twoSentences =
        "That makes total sense to me, mate. The build fell over again last night.";

      const wholeTwo = yield* openObserved();
      wholeTwo.stream.pushText(twoSentences);
      yield* wholeTwo.settle;
      expect(wholeTwo.tokens).toEqual(["That makes total sense to me, mate."]);
      expect(yield* wholeTwo.finish).toEqual([
        "That makes total sense to me, mate.",
        "The build fell over again last night.",
      ]);

      const byCharTwo = yield* openObserved();

      for (const char of twoSentences) {
        byCharTwo.stream.pushText(char);
      }

      yield* byCharTwo.settle;
      expect(byCharTwo.tokens).toEqual(["That makes total sense to me, mate."]);
      expect(yield* byCharTwo.finish).toEqual([
        "That makes total sense to me, mate.",
        "The build fell over again last night.",
      ]);

      const midClause = yield* openObserved();
      midClause.stream.pushText("That makes total sense to me, and we ");
      yield* midClause.settle;
      expect(midClause.tokens).toEqual([]);
      midClause.stream.pushText("ship it now.");
      yield* midClause.settle;
      expect(midClause.tokens).toEqual(["That makes total sense to me,"]);
      expect(yield* midClause.finish).toEqual([
        "That makes total sense to me,",
        "and we ship it now.",
      ]);
    })
);

it.live(
  "holds short first sentences under the unified minimum until a later boundary and sufficient following words arrive",
  () =>
    Effect.gen(function* shortFirstSentences() {
      const yeah = yield* openObserved();
      yeah.stream.pushText("Yeah. ");
      yield* yeah.settle;
      expect(yeah.tokens).toEqual([]);
      yeah.stream.pushText("I hear you loud and clear, and this line ");
      yield* yeah.settle;
      expect(yeah.tokens).toEqual(["Yeah. I hear you loud and clear,"]);
      yeah.stream.pushText("sounds way better than yesterday.");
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
      ohRight.stream.pushText(
        "That one is still waiting for the other desk, so give it "
      );
      yield* ohRight.settle;
      expect(ohRight.tokens).toEqual([
        "Oh. Right. That one is still waiting for the other desk,",
      ]);
      ohRight.stream.pushText("a minute.");
      expect(yield* ohRight.finish).toEqual([
        "Oh. Right. That one is still waiting for the other desk,",
        "so give it a minute.",
      ]);

      const laughsNo = yield* openObserved();
      laughsNo.stream.pushText("[laughs] No. ");
      yield* laughsNo.settle;
      expect(laughsNo.tokens).toEqual([]);
      laughsNo.stream.pushText(
        "That is not what I meant at all, and you know "
      );
      yield* laughsNo.settle;
      expect(laughsNo.tokens).toEqual([
        "[laughs] No. That is not what I meant at all,",
      ]);
      laughsNo.stream.pushText("it.");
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
  "keeps a trailing mood tag attached to its sentence as one piece, including 1-char streaming",
  () =>
    Effect.gen(function* trailingInlineTags() {
      for (const sentence of [
        "That makes total sense to me. [laughs]",
        "The build fell over again last night. [sighs]",
      ]) {
        const whole = yield* openObserved();
        whole.stream.pushText(sentence);
        yield* whole.settle;
        expect(whole.tokens).toEqual([]);
        expect(yield* whole.finish).toEqual([sentence]);

        const byChar = yield* openObserved();

        for (const char of sentence) {
          byChar.stream.pushText(char);
        }

        yield* byChar.settle;
        expect(byChar.tokens).toEqual([]);
        expect(yield* byChar.finish).toEqual([sentence]);
      }

      const followedByWords = yield* openObserved();
      followedByWords.stream.pushText(
        "That makes total sense to me. [laughs] Let us ship it."
      );
      yield* followedByWords.settle;
      expect(followedByWords.tokens).toEqual(["That makes total sense to me."]);
      expect(yield* followedByWords.finish).toEqual([
        "That makes total sense to me.",
        "[laughs] Let us ship it.",
      ]);
    })
);

it.live(
  "falls back to the normal splitter after 300 chars without a cut and stays linear on repeated abbreviations",
  () =>
    Effect.gen(function* longNoCutFallback() {
      const words = "word ".repeat(65);
      const stream = yield* openObserved();
      stream.stream.pushText(words);
      stream.stream.pushText("and a later comma, still waiting right here ");
      yield* stream.settle;
      expect(stream.tokens).toEqual([]);
      stream.stream.pushText("until sentence end. Next sentence here.");
      expect(yield* stream.finish).toEqual([
        `${words}and a later comma, still waiting right here until sentence end.`,
        "Next sentence here.",
      ]);

      for (const input of ["Dr. ".repeat(500), ".".repeat(500)]) {
        const runner = firstClauseTokenizer().stream();
        const start = performance.now();

        for (let index = 0; index < input.length; index += 4) {
          runner.pushText(input.slice(index, index + 4));
        }

        const elapsedMs = performance.now() - start;
        runner.close();
        expect(elapsedMs).toBeLessThan(150);
      }
    })
);

it.live(
  "wakes a waiting reader on close, on empty endInput, and on 300-char tail handoff",
  () =>
    Effect.gen(function* wakeWaitingReaders() {
      const closeEmpty = firstClauseTokenizer().stream();

      const closeFiber = yield* Effect.promise(() => closeEmpty.next()).pipe(
        Effect.forkScoped
      );

      yield* Effect.yieldNow;
      closeEmpty.close();
      expect(
        (yield* Fiber.join(closeFiber).pipe(Effect.timeout(500))).done
      ).toBe(true);

      const endEmpty = firstClauseTokenizer().stream();

      const endFiber = yield* Effect.promise(() => endEmpty.next()).pipe(
        Effect.forkScoped
      );

      yield* Effect.yieldNow;
      endEmpty.endInput();
      expect((yield* Fiber.join(endFiber).pipe(Effect.timeout(500))).done).toBe(
        true
      );

      const tailHandoff = firstClauseTokenizer().stream();

      const handoffFiber = yield* Effect.promise(() => tailHandoff.next()).pipe(
        Effect.forkScoped
      );

      yield* Effect.promise(() => Promise.resolve()).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.repeat({ times: 4 })
      );
      const prefix = "word ".repeat(65);
      tailHandoff.pushText(prefix);
      tailHandoff.pushText("Done. Next sentence here.");
      const first = yield* Fiber.join(handoffFiber).pipe(Effect.timeout(500));
      expect(first.done).toBe(false);

      if (first.done !== true) {
        expect(first.value.token).toBe(`${prefix}Done.`);
      }

      tailHandoff.close();
    })
);

it.live(
  "preserves tail bracket tags across punctuation, flushes held tail tags at endInput, and closes tail on close",
  () =>
    Effect.gen(function* tailLifecycleAndCarry() {
      const internalPunct = yield* openObserved();
      internalPunct.stream.pushText(
        "Yeah, that makes total sense, and honestly [pause. Wait a second] we should keep going. Third sentence here."
      );
      expect(yield* internalPunct.finish).toEqual([
        "Yeah, that makes total sense,",
        "and honestly [pause. Wait a second] we should keep going.",
        "Third sentence here.",
      ]);

      const heldAtEnd = yield* openObserved();
      heldAtEnd.stream.pushText(
        "Yeah, that makes total sense, and here is the next line.\n[laughs]"
      );
      expect(yield* heldAtEnd.finish).toEqual([
        "Yeah, that makes total sense,",
        "and here is the next line.",
        "[laughs]",
      ]);

      const closing = firstClauseTokenizer().stream();
      closing.pushText("Yeah, that makes total sense, and we know ");
      const first = yield* Effect.promise(() => closing.next());
      expect(first.done).toBe(false);

      if (first.done !== true) {
        expect(first.value.token).toBe("Yeah, that makes total sense,");
      }

      const secondFiber = yield* Effect.promise(() => closing.next()).pipe(
        Effect.forkScoped
      );

      yield* Effect.yieldNow;
      closing.close();

      const second = yield* Fiber.join(secondFiber).pipe(Effect.timeout(500));
      expect(second.done).toBe(true);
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
      splitChunk.stream.pushText("let me check that right now, and I will ");
      yield* splitChunk.settle;
      expect(splitChunk.tokens).toEqual([
        "Wait [laughs], let me check that right now,",
      ]);
      splitChunk.stream.pushText("tell you.");
      expect(yield* splitChunk.finish).toEqual([
        "Wait [laughs], let me check that right now,",
        "and I will tell you.",
      ]);

      const midTag = yield* openObserved();
      midTag.stream.pushText("Wait [chuckles], ");
      yield* midTag.settle;
      expect(midTag.tokens).toEqual([]);
      midTag.stream.pushText("let me check that, just one second ");
      yield* midTag.settle;
      expect(midTag.tokens).toEqual(["Wait [chuckles], let me check that,"]);
      midTag.stream.pushText("please.");
      expect(yield* midTag.finish).toEqual([
        "Wait [chuckles], let me check that,",
        "just one second please.",
      ]);

      const sighs = yield* openObserved();
      sighs.stream.pushText("[sighs] Look, ");
      yield* sighs.settle;
      expect(sighs.tokens).toEqual([]);
      sighs.stream.pushText("here is the thing, it is actually ");
      yield* sighs.settle;
      expect(sighs.tokens).toEqual(["[sighs] Look, here is the thing,"]);
      sighs.stream.pushText("pretty simple.");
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
      commaInsideTag.stream.pushText("let us check the logs, right now ok ");
      yield* commaInsideTag.settle;
      expect(commaInsideTag.tokens).toEqual([
        "[clears throat, pauses] Alright, let us check the logs,",
      ]);
      expect(yield* commaInsideTag.finish).toEqual([
        "[clears throat, pauses] Alright, let us check the logs,",
        "right now ok",
      ]);

      const bareSentenceDot = yield* openObserved();
      bareSentenceDot.stream.pushText("[laughs]. Next sentence here.");
      expect(yield* bareSentenceDot.finish).toEqual([
        "[laughs]. Next sentence here.",
      ]);

      const splitAcrossBoundary = yield* openObserved();
      splitAcrossBoundary.stream.pushText("Yeah, that makes total sense, [lau");
      yield* splitAcrossBoundary.settle;
      expect(splitAcrossBoundary.tokens).toEqual([]);
      splitAcrossBoundary.stream.pushText("ghs] and honestly I love it.");
      yield* splitAcrossBoundary.settle;
      expect(splitAcrossBoundary.tokens).toEqual([
        "Yeah, that makes total sense,",
      ]);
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
      yield* Queue.offer(chunks, "that makes total sense, and honestly even ");

      const earlyText = yield* Deferred.await(firstFlushed).pipe(
        Effect.timeout(2000)
      );

      expect(earlyText).toBe("[laughs] Yeah, that makes total sense,");

      yield* Queue.offer(chunks, "with another comma, we keep it smooth. ");
      yield* Queue.offer(
        chunks,
        "Second sentence has its own comma, and still stays whole."
      );
      yield* Queue.end(chunks);

      const frames = yield* Fiber.join(synthesis);

      expect(wire.flushedInputs).toEqual([
        "[laughs] Yeah, that makes total sense,",
        "and honestly even with another comma, we keep it smooth.",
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
        "Yeah, that makes total sense, and honestly even with another comma, we keep it smooth. Second sentence has its own comma, and still stays whole.";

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
