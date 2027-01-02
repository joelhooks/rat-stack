import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  AudioFrame,
  decodeAffect,
  LlmProvider,
  makePrompt,
  makeTagRouter,
  openCall,
  SttProvider,
  TimedWord,
  TtsProvider,
  VoiceConfig,
} from "../src/index.js";
import { recordingStudio } from "../src/testing.js";
import { call, config, turn } from "./fixture.js";

const affect = { v: 1, to: "playback", n: 1, kind: "speaking", ttl_ms: 3000 };

it("accepts the seven affect kinds and applies the wire budget before JSON parsing", () => {
  for (const kind of [
    "listening",
    "thinking",
    "speaking",
    "barge_in",
    "laugh",
    "sigh",
    "whisper",
  ]) {
    const packet = { ...affect, kind };
    expect(decodeAffect(JSON.stringify(packet))).toEqual(Option.some(packet));
  }

  const limit = JSON.stringify(affect).padEnd(400);
  expect(Option.isSome(decodeAffect(limit))).toBe(true);
  expect(Option.isNone(decodeAffect(`${limit} `))).toBe(true);

  for (const fields of [
    { n: 0 },
    { n: 1.1 },
    { ttl_ms: 3001 },
    { kind: "mood" },
    { kind: "beat" },
    { beat: true },
    { mood: "bright" },
    { v: 2 },
    { to: "x".repeat(400) },
  ]) {
    expect(
      Option.isNone(decodeAffect(JSON.stringify({ ...affect, ...fields })))
    ).toBe(true);
  }

  expect(Option.isNone(decodeAffect("{"))).toBe(true);
});

it("rejects invalid profiles, including unsupported dialogue controls", () => {
  const decode = Schema.decodeUnknownOption(VoiceConfig, {
    onExcessProperty: "error",
  });

  for (const tts of [
    config.tts,
    { ...config.tts, cloneStrength: 0 },
    { ...config.tts, cloneStrength: 1 },
    { ...config.tts, cloneStrength: 1, gainDb: 5 },
    { ...config.tts, gainDb: 0 },
    { ...config.tts, gainDb: -3.5 },
    { model: "eleven_flash_v2_5" },
    { model: "eleven_flash_v2_5", gainDb: 2 },
    { model: "fish_drama3_int4" },
    { model: "inworld_tts2_flash" },
  ]) {
    expect(Option.isSome(decode({ ...config, tts }))).toBe(true);
  }

  expect(
    Option.isSome(
      decode({ ...config, stt: { model: "nova-3", turnDetector: "local" } })
    )
  ).toBe(true);

  for (const field of [
    { tts: { ...config.tts, similarity: 0.75 } },
    { tts: { ...config.tts, stability: 1.1 } },
    { tts: { ...config.tts, cloneStrength: -0.1 } },
    { tts: { ...config.tts, cloneStrength: 1.1 } },
    { tts: { ...config.tts, gainDb: Number.NaN } },
    { tts: { ...config.tts, gainDb: Number.POSITIVE_INFINITY } },
    { tts: { model: "eleven_flash_v2_5", cloneStrength: 1 } },
    { stt: { ...config.stt, eagerEotThreshold: 0.8 } },
    { recallTtlMs: 0 },
    { maxPendingBatches: 0 },
  ]) {
    expect(Option.isNone(decode({ ...config, ...field }))).toBe(true);
  }
});

it("accepts provider word clocks for the gate to sanitize", () => {
  expect(
    Schema.is(TimedWord)({ text: "word", startTime: 3.4, endTime: 3.304 })
  ).toBe(true);
});

it.prop(
  "keeps clock, recalled notes and utterances out of the frozen prompt prefix",
  {
    text: Schema.String,
    clock: Schema.String,
    notes: Schema.Array(Schema.String),
  },
  ({ text, clock, notes }) => {
    const build = makePrompt("example", ["rule"]);
    const baseline = build(turn, "before", []);
    const next = build({ ...turn, text }, clock, notes);
    expect(Object.isFrozen(next.prefix)).toBe(true);
    expect(Object.isFrozen(next.prefix.cache_control)).toBe(true);
    expect(next.prefix).toBe(baseline.prefix);
    expect(JSON.stringify(next.prefix)).toBe(
      JSON.stringify({
        text: "example\nrule",
        cache_control: { type: "ephemeral" },
      })
    );
    expect(next.tail).toEqual({ clock, recall: notes, turn: text });
  }
);

it("routes every split point once and keeps directions out of plain speech, captions and visemes", () => {
  const literal = `It costs [$5] [1] [-2] [+3] [${"a".repeat(65)}] [never closes. Still here.`;

  const input = `A[Laughs] B[sighs] C[whispers] D (laughs) [laughs softly][clears throat][skeptical 0.8][laguhs] ${literal}`;

  const plain = `A B C D (laughs)  ${literal}`;

  const expressive = `A [laughs]  B [sighs]  C [whispers]  D (laughs)  ${literal}`;

  const profiles = [
    ["eleven_v4_turbo", expressive],
    ["eleven_flash_v2_5", plain],
    ["inworld_tts2_flash", `A [laugh]  B [sigh]  C D (laughs)  ${literal}`],
    ["fish_drama3_int4", expressive],
  ] as const;

  for (const [model, expected] of profiles) {
    for (let offset = 0; offset <= input.length; offset += 1) {
      const router = makeTagRouter(model);

      const runs = [
        router.push(input.slice(0, offset)),
        router.push(input.slice(offset)),
        router.finish(),
      ];

      expect(runs.flatMap(({ expressions }) => expressions)).toEqual([
        "laugh",
        "sigh",
        "whisper",
      ]);
      expect(runs.map(({ captions }) => captions).join("")).toBe(plain);
      expect(runs.map(({ visemes }) => visemes).join("")).toBe(plain);
      expect(runs.map(({ speech }) => speech).join("")).toBe(expected);
      expect(router.finish().expressions).toEqual([]);
    }
  }
});

for (const [model, expected] of [
  ["eleven_v4_turbo", "Well [never mind.  [laughs]  That was fun."],
  ["eleven_flash_v2_5", "Well [never mind.  That was fun."],
] as const) {
  it(`${model} restarts a direction after an unclosed bracket at every split`, () => {
    const input = "Well [never mind. [laughs] That was fun.";
    const plain = "Well [never mind.  That was fun.";

    const splits = Array.from({ length: input.length + 1 }, (_, index) => [
      input.slice(0, index),
      input.slice(index),
    ]);

    for (const chunks of [...splits, input.split("")]) {
      const router = makeTagRouter(model);
      const runs = [...chunks.map(router.push), router.finish()];
      expect(runs.map(({ speech }) => speech).join("")).toBe(expected);
      expect(runs.map(({ captions }) => captions).join("")).toBe(plain);
      expect(runs.map(({ visemes }) => visemes).join("")).toBe(plain);
      expect(runs.flatMap(({ expressions }) => expressions)).toEqual(["laugh"]);
    }
  });
}

const recorded = {
  turn: {
    type: "TurnInfo",
    event: "EagerEndOfTurn",
    transcript: "say something",
    audio_window_start: 0,
    audio_window_end: 0.32,
  },
  dialogue: {
    model_id: "eleven_v4_turbo",
    output_format: "pcm_16000",
    sync_alignment: "true",
  },
  alignment: [
    { text: "Sounds ", startTime: 0, endTime: 0.07 },
    { text: "good.", startTime: 0.07, endTime: 0.12 },
  ],
  frames: [1600, 320],
} as const;

it.effect(
  "plays the synthetic eager and final turn with both aligned PCM frames through in-memory providers",
  () =>
    Effect.gen(function* fromRecording() {
      const utterance = { text: recorded.turn.transcript, revision: "v1" };

      const studio = recordingStudio({
        admitted: call,
        transcripts: [
          { event: "eager", text: utterance.text },
          { event: "final", text: utterance.text },
        ],
        reply: ["Sounds [lau", "ghs]good."],
        output: recorded.frames.map((samples, index) =>
          AudioFrame.make({
            sampleRate: 16_000,
            channels: 1,
            audio: new Uint8Array(samples * 2).fill(4),
            words: recorded.alignment.slice(index, index + 1),
          })
        ),
      });

      const play = Effect.gen(function* play() {
        const session = yield* openCall(call, config);
        yield* session.skipGreeting();
        const stt = yield* SttProvider;
        const model = yield* LlmProvider;
        const tts = yield* TtsProvider;
        const router = makeTagRouter(recorded.dialogue.model_id);
        const transcripts = yield* Stream.runCollect(stt.listen(config.stt));
        let id = 0;
        const words: string[] = [];

        for (const message of transcripts) {
          const current = { ...utterance, text: message.text };

          if (message.event === "eager") {
            id = yield* session.prepare(current);
            const prompt = makePrompt("example", [])(current, "now", []);
            const chunks = yield* Stream.runCollect(model.generate(prompt));
            const routed = [...chunks.map(router.push), router.finish()];

            const speech = Stream.fromIterable(
              routed.map(({ speech: text }) => text)
            );

            const cues = routed.flatMap(({ expressions }) => expressions);

            const frames = yield* Stream.runCollect(
              tts.synthesize(config.tts, speech)
            );

            for (const frame of frames) {
              words.push(...frame.words.map(({ text }) => text));
              yield* session.push(id, {
                ...frame,
                expressions: cues.splice(0),
              });
            }

            yield* session.finish(id);
          }

          if (message.event === "final") {
            yield* TestClock.adjust(650);
            expect(studio.frames).toEqual([]);
            expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
              "listening",
              "thinking",
            ]);
            yield* session.commit(id, current);
          }
        }

        yield* TestClock.adjust(1);
        expect(words.join("")).toBe("Sounds good.");
      });

      yield* play.pipe(Effect.provide(studio.layer));
      expect(studio.synthesized).toEqual(["Sounds  [laughs] good."]);
      expect(studio.frames.map(({ audio }) => audio.byteLength / 2)).toEqual([
        1600, 320,
      ]);
      expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
        "listening",
        "thinking",
        "speaking",
        "laugh",
        "listening",
      ]);
    })
);
