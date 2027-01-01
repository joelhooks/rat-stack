import type { TimedString } from "@livekit/agents";

export const clockRewound = (latest: number, start: number) =>
  latest * 1000 - start * 1000 > 300;

export const speechWords = (
  timedTranscripts: readonly TimedString[] | undefined
) =>
  (timedTranscripts ?? []).map(({ text, startTime, endTime }) =>
    startTime === undefined || endTime === undefined
      ? { text }
      : { text, startTime, endTime }
  );
