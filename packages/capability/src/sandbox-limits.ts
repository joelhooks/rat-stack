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

const characterCost = (
  point: number,
  index: number,
  text: string,
  json: boolean
): number => {
  if (json) {
    if (jsonShortEscapes.has(point)) {
      return 2;
    }

    if (point < 0x20 || isLoneSurrogate(point, index, text)) {
      return 6;
    }
  } else if (isLoneSurrogate(point, index, text)) {
    return 3;
  }

  return utf8Cost(point);
};

const prefix = (text: string, budget: number, json: boolean): string => {
  let remaining = Math.max(0, budget - (json ? 2 : 0));
  let index = 0;

  while (index < text.length) {
    const point = text.codePointAt(index) ?? 0;
    const cost = characterCost(point, index, text, json);

    if (cost > remaining) {
      break;
    }

    remaining -= cost;
    index += point > 0xff_ff ? 2 : 1;
  }

  return text.slice(0, index);
};

export const boundOutput = (run: SandboxRun, budget?: number): SandboxRun => {
  if (budget === undefined) {
    return { ...run, truncated: run.truncated ?? false };
  }

  const encoded = JSON.stringify(run.result) ?? "null";
  let { result } = run;
  let used = 0;

  if (result !== null) {
    used = encoded.length > budget ? Number.POSITIVE_INFINITY : bytes(encoded);
  }

  let truncated = run.truncated ?? false;

  if (used > budget) {
    result = budget < 2 ? null : prefix(encoded, budget, true);
    used = result === null ? 0 : bytes(JSON.stringify(result));
    truncated = true;
  }

  const logs: string[] = [];

  for (const log of run.logs) {
    const kept = prefix(log, Math.max(0, budget - used), false);

    if (kept !== "" || log === "") {
      logs.push(kept);
    }

    used += bytes(kept);

    if (kept !== log) {
      truncated = true;
      break;
    }
  }

  return { ...run, logs, result, truncated };
};
