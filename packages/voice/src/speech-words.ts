import type { TimedString } from "@livekit/agents";

export const speechWords = (
  timedTranscripts: readonly TimedString[] | undefined
) =>
  (timedTranscripts ?? []).map(({ text, startTime, endTime }) =>
    startTime === undefined || endTime === undefined
      ? { text }
      : { text, startTime, endTime }
  );
