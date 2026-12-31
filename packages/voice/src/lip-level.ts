import { numbers } from "./lip-kit.js";

export const roundEven = (value: number) => {
  const lower = Math.floor(value);
  const fraction = value - lower;

  return fraction > 0.5 || (fraction === 0.5 && lower % 2 !== 0)
    ? lower + 1
    : lower;
};

const hannWeights = (length: number) => {
  const hann = Float64Array.from(
    { length },
    (_, index) =>
      0.5 - 0.5 * Math.cos((2 * Math.PI * (index + 1)) / (length + 1))
  );

  const energy = hann.reduce((sum, weight) => sum + weight * weight, 0);
  const scale = Math.sqrt(2 / (length * energy)) / 32_768;

  return hann.map((weight) => weight * scale);
};

const goertzelWindow = (length: number, rate: number) => {
  const weights = hannWeights(length);

  const edge = (hz: number) =>
    Math.min(Math.floor(length / 2) + 1, roundEven((hz * length) / rate));

  const start = edge(numbers.bands[0]);
  const stops = numbers.bands.slice(1).map((hz) => edge(hz) - start);
  const bins = stops.at(-1) ?? 0;

  const coefficients = Float64Array.from(
    { length: bins },
    (_, bin) => 2 * Math.cos((2 * Math.PI * (start + bin)) / length)
  );

  const previous = new Float64Array(bins);
  const older = new Float64Array(bins);

  return (samples: Int16Array) => {
    const unpaired = length % 2;
    previous.fill(unpaired * (samples[0] ?? 0) * (weights[0] ?? 0));
    older.fill(0);

    for (let index = unpaired; index < length; index += 2) {
      const first = (samples[index] ?? 0) * (weights[index] ?? 0);
      const second = (samples[index + 1] ?? 0) * (weights[index + 1] ?? 0);

      for (let bin = 0; bin < bins; bin += 1) {
        const coefficient = coefficients[bin] ?? 0;
        const last = previous[bin] ?? 0;
        const next = first + coefficient * last - (older[bin] ?? 0);
        older[bin] = next;
        previous[bin] = second + coefficient * next - last;
      }
    }

    let bin = 0;

    return stops.map((stop) => {
      let power = 0;

      while (bin < stop) {
        const a = previous[bin] ?? 0;
        const b = older[bin] ?? 0;
        power += a * a + b * b - (coefficients[bin] ?? 0) * a * b;
        bin += 1;
      }

      return Math.min(
        0,
        Math.max(numbers.floor, 10 * Math.log10(power + 1e-12))
      );
    });
  };
};

export const bandMeter = () => {
  const windows = new Map<string, ReturnType<typeof goertzelWindow>>();

  return (samples: Int16Array, rate: number) => {
    const key = `${rate}/${samples.length}`;
    let measure = windows.get(key);

    if (!measure) {
      measure = goertzelWindow(samples.length, rate);
      windows.set(key, measure);
    }

    return measure(samples);
  };
};
