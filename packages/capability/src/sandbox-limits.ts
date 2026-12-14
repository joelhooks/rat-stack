import type { SandboxRun } from "./sandbox-port.js";

export { resolveLimits } from "./sandbox-limits-schema.js";

export type { SandboxLimits } from "./sandbox-limits-schema.js";

const encoder = new TextEncoder();

const bytes = (text: string): number => encoder.encode(text).length;

const jsonShortEscapes = new Set([8, 9, 10, 12, 13, 34, 92]);

const isLoneSurrogate = (code: number, index: number, text: string) => {
  if (code >= 0xd8_00 && code <= 0xdb_ff) {
    const next = text.codePointAt(index + 1) ?? 0;

    return !(next >= 0xdc_00 && next <= 0xdf_ff);
  }

  return code >= 0xdc_00 && code <= 0xdf_ff;
};

const utf8Cost = (point: number): number => {
  if (point < 0x80) {
    return 1;
  }

  if (point < 0x8_00) {
    return 2;
  }

  return point < 0x1_00_00 ? 3 : 4;
};

const characterCost = (point: number, index: number, text: string): number => {
  if (jsonShortEscapes.has(point)) {
    return 2;
  }

  if (point < 0x20 || isLoneSurrogate(point, index, text)) {
    return 6;
  }

  return utf8Cost(point);
};

export const jsonPrefix = (text: string, budget: number): string => {
  let remaining = Math.max(0, budget - 2);
  let index = 0;

  while (index < text.length) {
    const point = text.codePointAt(index) ?? 0;
    const cost = characterCost(point, index, text);

    if (cost > remaining) {
      break;
    }

    remaining -= cost;
    index += point > 0xff_ff ? 2 : 1;
  }

  return text.slice(0, index);
};

const jsonBytes = (value: SandboxRun | string): number =>
  bytes(JSON.stringify(value));

const NULL_BYTES = 4;

const unbounded = (
  run: SandboxRun,
  resultPrefix: string | undefined
): SandboxRun =>
  resultPrefix === undefined
    ? { ...run, truncated: run.truncated ?? false }
    : { ...run, result: resultPrefix, truncated: true };

const resultCost = (
  run: SandboxRun,
  resultPrefix: string | undefined,
  room: number
) => {
  if (resultPrefix !== undefined) {
    return { encoded: resultPrefix, size: Number.POSITIVE_INFINITY };
  }

  const encoded = JSON.stringify(run.result) ?? "null";

  return {
    encoded,
    size: encoded.length > room ? Number.POSITIVE_INFINITY : bytes(encoded),
  };
};

export const boundOutput = (
  { resultPrefix, ...run }: SandboxRun,
  budget?: number
): SandboxRun => {
  if (budget === undefined) {
    return unbounded(run, resultPrefix);
  }

  const base =
    jsonBytes({ ...run, logs: [], result: null, truncated: false }) -
    NULL_BYTES;

  const room = budget - base;
  const { encoded, size } = resultCost(run, resultPrefix, room);

  let truncated = run.truncated ?? false;
  let { result } = run;
  let remaining = room - size;

  if (size > room) {
    if ((resultPrefix === undefined && result === null) || room < 2) {
      return {
        ...run,
        logs: [],
        result: null,
        truncated:
          truncated ||
          resultPrefix !== undefined ||
          result !== null ||
          run.logs.length > 0,
      };
    }

    const cut = jsonPrefix(encoded, room);

    truncated = true;
    result = cut;
    remaining = room - jsonBytes(cut);
  }

  const logs: string[] = [];

  for (const log of run.logs) {
    const space = remaining - (logs.length > 0 ? 1 : 0);
    const kept = space < 2 ? undefined : jsonPrefix(log, space);

    if (kept === undefined || (kept === "" && log !== "")) {
      truncated = true;
      break;
    }

    logs.push(kept);
    remaining = space - jsonBytes(kept);

    if (kept !== log) {
      truncated = true;
      break;
    }
  }

  return { ...run, logs, result, truncated };
};
