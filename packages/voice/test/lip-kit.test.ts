import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { numbers, tables } from "../src/lip-kit.js";
import { bandMeter } from "../src/lip-level.js";
import { lipLine, validLineName } from "../src/lip-line.js";
import { sounds } from "../src/lip-sounds.js";
import cases from "./fixtures/lip-cases-1.json" with { type: "json" };

const recordings = new Map(Object.entries(cases.sounds));

const recording = (key: string) => {
  const sound = recordings.get(key);

  if (!sound) {
    throw new Error("Missing synthetic audio");
  }

  return { ...sound, audio: Buffer.from(sound.pcm, "base64") };
};

it("keeps the protocol limits and ordered spelling tables in sync with kit 4", () => {
  expect(cases.kit).toBe(4);
  expect(numbers).toEqual(cases.numbers);
  expect(tables).toEqual(cases.tables);
});

it("matches all five bands within one millionth of a decibel across window lengths", () => {
  const level = bandMeter();
  expect(cases.levels).toHaveLength(10);

  for (const { sound, from, to, db } of cases.levels) {
    const { audio, rate } = recording(sound);

    const samples = Int16Array.from({ length: to - from }, (_, index) =>
      audio.readInt16LE(2 * (index + from))
    );

    const measured = level(samples, rate);
    expect(measured).toHaveLength(5);

    for (const [index, expected] of db.entries()) {
      expect(
        Math.abs((measured[index] ?? Number.NaN) - expected)
      ).toBeLessThanOrEqual(1e-6);
    }
  }
});

const sound = Schema.Tuple([Schema.String, Schema.Int, Schema.Int]);

it("matches the ordered sounds and millisecond offsets of all 143 spellings", () => {
  const spellings = Schema.decodeUnknownSync(
    Schema.Array(Schema.Tuple([Schema.String, Schema.Array(sound)]))
  )(cases.spelling);

  expect(spellings).toHaveLength(143);

  for (const [word, expected] of spellings) {
    expect(sounds(word), word).toEqual(expected);
  }
});

it("checks every candidate reply name before starting a line", () => {
  expect(cases.names).toHaveLength(7);

  for (const [name, accepted] of cases.names) {
    expect(validLineName(name)).toBe(accepted);
  }
});

const time = Schema.NullOr(Schema.Finite);

const frame = Schema.Struct({
  sound: Schema.String,
  from: Schema.Natural,
  to: Schema.Natural,
  words: Schema.Array(Schema.Tuple([Schema.String, time, time])),
});

const decodeBatch = Schema.decodeUnknownSync(
  Schema.Array(Schema.NullOr(frame))
);

const input = (slice: typeof frame.Type | null) => {
  if (!slice) {
    return null;
  }

  const { audio, channels, rate } = recording(slice.sound);
  const stride = 2 * channels;

  return {
    audio: audio.subarray(slice.from * stride, slice.to * stride),
    sampleRate: rate,
    channels,
    words: slice.words.map(([text, startTime, endTime]) => ({
      text,
      startTime,
      endTime,
    })),
  };
};

it("replays every batch of all 40 replies with 62 byte-identical packets and three drops", () => {
  let count = 0;
  let dropped = 0;
  expect(cases.replies).toHaveLength(40);

  for (const { name, line, to, batches, messages } of cases.replies) {
    const reply = lipLine(line);
    expect(batches.length, name).toBe(messages.length);

    for (const [index, batch] of batches.entries()) {
      const frames = decodeBatch(batch).map(input);
      const expected = messages[index];
      const make = () => [...reply.messages(frames, to)];

      if (expected === null) {
        expect(make, name).toThrow(RangeError);
        dropped += 1;
        break;
      }

      const packets = make();
      expect(
        packets.map((packet) => Buffer.from(packet).toString()),
        name
      ).toEqual(expected);

      for (const packet of packets) {
        expect(packet.byteLength).toBeLessThanOrEqual(numbers.packet);
      }

      count += packets.length;
    }
  }

  expect({ count, dropped }).toEqual({ count: 62, dropped: 3 });
});

it("closes a partially consumed batch at the next sequence and the last delivered hop", () => {
  const reply = lipLine("cut");
  const { audio, rate, channels } = recording("voice22");
  const frames = [{ audio, sampleRate: rate, channels, words: [] }];
  const packets = reply.messages(frames, "peer");
  const first = packets.next();
  expect(first.done).toBe(false);
  packets.return();
  const [end] = reply.messages([null], "peer");
  expect(end?.toString()).toBe(
    '{"to":"peer","line":"cut","n":2,"hop":100,"loud":"","end":1}'
  );
});
