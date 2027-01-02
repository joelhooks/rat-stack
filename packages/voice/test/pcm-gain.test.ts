import { expect, it } from "@effect/vitest";
import { Schema } from "effect";

import { applyPcmGain, PCM_CEILING } from "../src/pcm-gain.js";

const int16 = Schema.Int.check(
  Schema.isBetween({ minimum: -32_768, maximum: 32_767 })
);

const encodeSamples = (samples: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);

  for (const [index, sample] of samples.entries()) {
    view.setInt16(index * 2, sample, true);
  }

  return bytes;
};

const decodeSamples = (bytes: Uint8Array): number[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];

  for (let offset = 0; offset + 1 < bytes.byteLength; offset += 2) {
    out.push(view.getInt16(offset, true));
  }

  return out;
};

it("sets the -1 dBFS ceiling strictly at or below -1 dBFS", () => {
  expect(PCM_CEILING).toBe(29_204);
  expect(20 * Math.log10(PCM_CEILING / 32_768)).toBeLessThanOrEqual(-1);
  expect(20 * Math.log10((PCM_CEILING + 1) / 32_768)).toBeGreaterThan(-1);
});

it.prop(
  "gain 0 changes no sample for any input",
  {
    samples: Schema.Array(int16),
  },
  ({ samples }) => {
    const input = encodeSamples(samples);
    const snapshot = Uint8Array.from(input);
    const output = applyPcmGain(input, 0);
    expect(output).toEqual(snapshot);
    expect(decodeSamples(output)).toEqual(samples);
  }
);

it.prop(
  "no sample goes over the -1 dBFS ceiling for any input and any non-zero gain",
  {
    samples: Schema.Array(int16),
    gainDb: Schema.Finite.check(Schema.makeFilter((value) => value !== 0)),
  },
  ({ samples, gainDb }) => {
    const input = encodeSamples(samples);
    const output = applyPcmGain(input, gainDb);
    const decoded = decodeSamples(output);

    expect(decoded).toHaveLength(samples.length);

    for (const [index, sample] of decoded.entries()) {
      expect(Math.abs(sample)).toBeLessThanOrEqual(PCM_CEILING);

      if (samples[index] === 0) {
        expect(sample).toBe(0);
      }
    }
  }
);

it("scales quiet samples by the exact linear dB ratio and clamps extreme gains safely", () => {
  const quiet = encodeSamples([
    -10_000, -1000, 0, 1000, 10_000, 32_767, -32_768,
  ]);

  const boosted = decodeSamples(applyPcmGain(quiet, 5));
  const factor = 10 ** (5 / 20);

  expect(boosted).toEqual([
    Math.round(-10_000 * factor),
    Math.round(-1000 * factor),
    0,
    Math.round(1000 * factor),
    Math.round(10_000 * factor),
    PCM_CEILING,
    -PCM_CEILING,
  ]);

  const extreme = decodeSamples(applyPcmGain(quiet, 10_000));
  expect(extreme).toEqual([
    -PCM_CEILING,
    -PCM_CEILING,
    0,
    PCM_CEILING,
    PCM_CEILING,
    PCM_CEILING,
    -PCM_CEILING,
  ]);

  const muted = decodeSamples(applyPcmGain(quiet, -10_000));
  expect(muted).toEqual([0, 0, 0, 0, 0, 0, 0]);
});

it("handles unaligned byteOffset views without mutating the source buffer", () => {
  const backing = new Uint8Array(7);
  const view = new DataView(backing.buffer, 1, 6);
  view.setInt16(0, 1000, true);
  view.setInt16(2, -1000, true);
  view.setInt16(4, 30_000, true);
  const slice = backing.subarray(1, 7);
  const before = Uint8Array.from(slice);

  const output = applyPcmGain(slice, 6);
  expect(slice).toEqual(before);
  expect(decodeSamples(output)).toEqual([
    Math.round(1000 * 10 ** (6 / 20)),
    Math.round(-1000 * 10 ** (6 / 20)),
    PCM_CEILING,
  ]);
});
