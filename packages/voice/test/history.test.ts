import { expect, it } from "@effect/vitest";
import { createTimedString } from "@livekit/agents";
import { Schema } from "effect";

import { heardText } from "../src/history.js";
import type { ReplyText } from "../src/history.js";
import { speechWords } from "../src/speech-words.js";

const first = { text: "First ", startTime: 0, endTime: 0.1 };

const last = { text: "last.", startTime: 0.2, endTime: 0.3 };

const reply = (words: ReplyText["words"]) => ({
  id: 1,
  captions: "First last.",
  words,
});

const cut = (playedMs: number) => ({
  replyId: 1,
  outcome: "cut" as const,
  playedMs,
});

it.prop(
  "only complete word intervals count, including the exact end boundary",
  {
    playedMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
  },
  ({ playedMs }) => {
    const words = [
      first,
      { text: "[sighs]", startTime: 0.1, endTime: 0.2 },
      last,
    ];

    for (const ms of [0, 99, 100, 299, 300, playedMs]) {
      const expected = ["First", "last."]
        .slice(0, Number(ms >= 100) + Number(ms >= 300))
        .join(" ");

      expect(heardText(reply(words), cut(ms))).toBe(expected);
    }
  }
);

it("stops at the first missing or invalid interval", () => {
  for (const gap of [
    { text: "unknown" },
    ...speechWords([
      createTimedString({ text: "missing end", startTime: 0.1 }),
      createTimedString({ text: "missing start", endTime: 0.15 }),
    ]),
    { text: "negative", startTime: -1, endTime: 0.15 },
    { text: "backwards", startTime: 0.18, endTime: 0.12 },
    { text: "invalid", startTime: Number.NaN, endTime: 0.2 },
    { text: "infinite", startTime: 0.1, endTime: Number.POSITIVE_INFINITY },
    { text: "invalid", startTime: 0.1, endTime: Number.NaN },
  ]) {
    expect(heardText(reply([first, gap, last]), cut(400))).toBe("First");
  }

  expect(heardText(reply([]), cut(400))).toBe("");
  expect(heardText(reply([{ text: "First" }, last]), cut(400))).toBe("");
  expect(
    heardText(
      reply([first, { text: "[laughs", startTime: 0.1, endTime: 0.15 }]),
      cut(150)
    )
  ).toBe("First");
});

it("allows 100 ms overlap and zero duration but never skips an unfinished word", () => {
  const words = reply([
    { ...first, endTime: 0.3 },
    { text: "next", startTime: 0.2, endTime: 0.25 },
    { ...last, startTime: 0.3 },
  ]);

  expect(heardText(words, cut(299))).toBe("");
  expect(heardText(words, cut(300))).toBe("First next last.");
});

it("stops only beyond 300 ms back from the latest word start", () => {
  const words = reply([
    { ...first, startTime: 0.4, endTime: 0.5 },
    { text: "next", startTime: 0.1, endTime: 0.2 },
    { ...last, startTime: 0.099 },
  ]);

  expect(heardText(words, cut(500))).toBe("First next");
});

it("requires positive measured audio for every outcome and never borrows another reply's clock", () => {
  const complete = reply([first, last]);

  for (const outcome of ["cut", "failed", "finished"] as const) {
    expect(heardText(complete, { ...cut(0), outcome })).toBe("");
    expect(heardText(complete, { ...cut(400), outcome, replyId: 2 })).toBe("");
  }

  expect(heardText(complete, cut(Number.NaN))).toBe("");
  expect(heardText(complete, cut(Number.POSITIVE_INFINITY))).toBe("");
});
