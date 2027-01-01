import { Predicate, Schema } from "effect";

import type { AudioFrame } from "./contracts.js";
import { numbers } from "./lip-kit.js";
import { bandMeter, roundEven } from "./lip-level.js";
import { sounds } from "./lip-sounds.js";
import type { LipSound } from "./lip-sounds.js";
import { clockRewound } from "./speech-words.js";

interface Word {
  readonly text: string;
  readonly startTime?: number | null;
  readonly endTime?: number | null;
}

export interface LipFrame extends Omit<typeof AudioFrame.Type, "words"> {
  readonly words: readonly Word[];
}

type Cue = readonly [start: number, end: number, sounds: readonly LipSound[]];

interface Packet {
  readonly to: string;
  readonly line: string;
  readonly n: number;
  readonly hop: number;
  readonly loud: string;
  words?: Cue[];
  end?: 1;
}

export const validLineName = Schema.is(
  Schema.String.check(Schema.isPattern(/^[!-~]{1,16}$/u))
);

const makeWords = () => {
  let last = 0;
  let inside = 0;

  return ({ text: raw, startTime, endTime }: Word): Cue | undefined => {
    const text = raw.trim();
    const open = text.lastIndexOf("[");
    const close = text.lastIndexOf("]");
    const directed = inside > 0 || open !== -1;

    if (open !== -1 || close !== -1) {
      inside = open > close ? numbers.direction : 0;
    } else {
      inside = Math.max(0, inside - 1);
    }

    if (Predicate.isNullish(startTime) || Predicate.isNullish(endTime)) {
      return undefined;
    }

    if (
      !Number.isFinite(startTime) ||
      !Number.isFinite(endTime) ||
      clockRewound(last, startTime)
    ) {
      throw new RangeError("Invalid reply clock");
    }

    last = Math.max(last, startTime);

    if (!text || endTime <= startTime) {
      return undefined;
    }

    return [
      roundEven(startTime * 1000),
      roundEven(endTime * 1000),
      directed ? [] : sounds(text),
    ];
  };
};

const makeLoudness = () => {
  const level = bandMeter();
  let rate = 0;
  let base = 0;
  let hops = 0;
  let rest = new Int16Array(0);
  const offset = (hop: number) => roundEven(hop * numbers.hop * rate) - base;

  return ({ audio, sampleRate, channels }: LipFrame, loud: number[]) => {
    const stride = 2 * channels;

    if (
      !Number.isSafeInteger(sampleRate) ||
      sampleRate <= 0 ||
      !Number.isSafeInteger(channels) ||
      channels <= 0 ||
      audio.byteLength % stride !== 0 ||
      (rate && rate !== sampleRate)
    ) {
      throw new RangeError("Invalid or changing PCM format");
    }

    rate = sampleRate;
    const data = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
    const samples = new Int16Array(rest.length + data.byteLength / stride);
    samples.set(rest);

    for (let index = 0; index < data.byteLength; index += stride) {
      samples[rest.length + index / stride] = data.getInt16(index, true);
    }

    while (offset(hops + 2) <= samples.length) {
      const window = samples.subarray(offset(hops), offset(hops + 2));

      for (const db of level(window, rate)) {
        loud.push(roundEven(-3 * db));
      }

      hops += 1;
    }

    const consumed = offset(hops);
    rest = samples.slice(consumed);
    base += consumed;
  };
};

const bands = numbers.bands.length - 1;

const chunk = 100 * bands;

export const lipLine = (
  id: string = Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString(
    "hex"
  )
) => {
  if (!validLineName(id)) {
    throw new RangeError("Invalid reply name");
  }

  const measure = makeLoudness();
  const cue = makeWords();
  let sequence = 0;
  let sentHops = 0;

  const emit = (packet: Packet, length: number) => {
    const bytes = Buffer.from(JSON.stringify(packet));

    if (bytes.byteLength > numbers.packet) {
      throw new RangeError("Lip packet exceeds the wire limit");
    }

    sequence += 1;
    sentHops += length / bands;

    return bytes;
  };

  const messages = function* messages(
    batch: readonly (LipFrame | null)[],
    to: string
  ) {
    const loud: number[] = [];
    const words: Cue[] = [];
    const end = batch.at(-1) === null;

    for (const frame of batch) {
      if (frame) {
        measure(frame, loud);

        for (const word of frame.words) {
          const timed = cue(word);

          if (timed) {
            words.push(timed);
          }
        }
      }
    }

    if (!loud.length && !words.length && !end) {
      return;
    }

    const header = (from: number): Packet => ({
      to,
      line: id,
      n: sequence + 1,
      hop: sentHops,
      loud: Buffer.from(loud.slice(from, from + chunk)).toString("base64"),
    });

    let from = 0;

    while (loud.length - from > chunk) {
      yield emit(header(from), chunk);
      from += chunk;
    }

    let packet = header(from);
    let size = Buffer.byteLength(JSON.stringify(packet)) + 30;

    for (const word of words) {
      const extra = Buffer.byteLength(JSON.stringify(word)) + 1;

      if (size + extra > numbers.packet) {
        yield emit(packet, loud.length - from);
        from = loud.length;
        packet = header(from);
        size = Buffer.byteLength(JSON.stringify(packet)) + 30;
      }

      packet.words ??= [];
      packet.words.push(word);
      size += extra;
    }

    if (end) {
      packet.end = 1;
    }

    yield emit(packet, loud.length - from);
  };

  return { id, messages };
};
