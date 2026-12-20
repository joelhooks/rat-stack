import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { LoopEvent } from "./classifier.ts";
import { Identity, Timestamp } from "./classifier.ts";
import type { EventSourceUnavailable } from "./event-source-unavailable.ts";

export { EventSourceUnavailable } from "./event-source-unavailable.ts";

export const ReplayCursorSchema = Schema.Struct({
  at: Timestamp,
  eventId: Identity,
});

export type ReplayCursor = typeof ReplayCursorSchema.Type;

export const replayPageSize = 128;

export class EventSource extends Context.Service<
  EventSource,
  {
    readonly page: (
      after: ReplayCursor | null,
      take: number
    ) => Effect.Effect<readonly LoopEvent[], EventSourceUnavailable>;
  }
>()("@rat-stack/loops/source/EventSource") {}

export const compareCursors = (left: ReplayCursor, right: ReplayCursor) =>
  left.at - right.at ||
  (left.eventId < right.eventId ? -1 : Number(left.eventId !== right.eventId));
