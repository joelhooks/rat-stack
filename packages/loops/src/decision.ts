import { Schema } from "effect";

import { Action, Identity, LoopTitle, Probability } from "./classifier.ts";
import type { CandidateLoop, Classification, LoopEvent } from "./classifier.ts";

export const ThresholdsSchema = Schema.Struct({
  ambiguous: Probability,
  open: Probability,
  advance: Probability,
  waiting: Probability,
  close: Probability,
}).check(
  Schema.makeFilter(
    ({ ambiguous, open, advance, waiting, close }) =>
      (ambiguous < Math.min(open, advance, waiting) &&
        close > Math.max(open, advance, waiting)) ||
      "Expected the ambiguous floor below all action bars and the close bar above all others."
  )
);

export type Thresholds = typeof ThresholdsSchema.Type;

export const defaultThresholds = ThresholdsSchema.make({
  ambiguous: 0.5,
  open: 0.75,
  advance: 0.7,
  waiting: 0.75,
  close: 0.95,
});

const UpdateAction = Schema.Literals(["advance", "waiting", "close"]);

export const DecisionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("Noise") }),
  Schema.Struct({ kind: Schema.Literal("Ignore"), action: Action }),
  Schema.Struct({
    kind: Schema.Literal("Escalate"),
    action: Action,
    candidateIds: Schema.Array(Identity).check(Schema.isMaxLength(20)),
  }),
  Schema.Struct({
    kind: Schema.Literal("Open"),
    loopId: Identity,
    title: LoopTitle,
  }),
  Schema.Struct({
    kind: Schema.Literal("Update"),
    loopId: Identity,
    action: UpdateAction,
  }),
]);

export type Decision = typeof DecisionSchema.Type;

export const eventLoopId = (eventId: string) =>
  JSON.stringify(["event", eventId]);

const openingTitle = (event: LoopEvent, proposed: string | undefined) => {
  if (proposed !== undefined) {
    return proposed;
  }

  const [link] = event.links;
  const url = link === undefined ? null : URL.parse(link);

  const label =
    url !== null && url.hostname !== ""
      ? `${url.host}${url.pathname}`
      : event.text;

  return (
    label.trim().replaceAll(/\s+/gu, " ").slice(0, 60).trimEnd() ||
    "Untitled loop"
  );
};

export const decide = (
  event: LoopEvent,
  candidates: readonly CandidateLoop[],
  score: Classification,
  thresholds: Thresholds
): Decision => {
  const { action, chosen, fits, pAction } = score;

  if (action === "noise") {
    return { kind: "Noise" };
  }

  const matchScore =
    score.candidates.find(({ loopId }) => loopId === chosen)?.p ?? 0;

  const confidence =
    action === "open" ? pAction : Math.min(fits, matchScore, pAction);

  if (confidence < thresholds.ambiguous) {
    return { kind: "Ignore", action };
  }

  const validTarget =
    action === "open"
      ? chosen === "new" && fits < thresholds.ambiguous
      : chosen !== "new" && candidates.some(({ loopId }) => loopId === chosen);

  if (!validTarget || confidence < thresholds[action]) {
    return {
      kind: "Escalate",
      action,
      candidateIds: candidates.map(({ loopId }) => loopId),
    };
  }

  return action === "open"
    ? {
        kind: "Open",
        loopId: eventLoopId(event.eventId),
        title: openingTitle(event, score.title),
      }
    : { kind: "Update", loopId: chosen, action };
};

const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export const selectCandidates = (
  event: LoopEvent,
  loops: readonly CandidateLoop[]
): readonly CandidateLoop[] => {
  const tokens = new Set(words(event.text));

  return loops
    .flatMap((loop) => {
      if (
        loop.person !== event.person ||
        loop.scope !== event.scope ||
        loop.state === "closed" ||
        loop.updated > event.at
      ) {
        return [];
      }

      const hits = new Set(words(loop.title).filter((word) => tokens.has(word)))
        .size;

      return [{ loop, hits }];
    })
    .toSorted(
      (left, right) =>
        right.hits - left.hits ||
        right.loop.updated - left.loop.updated ||
        (left.loop.loopId < right.loop.loopId ? -1 : 1)
    )
    .slice(0, 20)
    .map(({ loop }) => loop);
};
