import { expect, it } from "@effect/vitest";
import { IsoDate } from "@rat-stack/core/contracts";
import { Effect, Match, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { HtmlCommand } from "effect/ui/html";
import { Story } from "effect/ui/testing";

import { Tube } from "../src/client/tube/component.js";
import { watchUrl, YoutubeVideoId } from "../src/client/tube/data.js";
import { TubeMessage, TubeProps } from "../src/client/tube/effect-ui-model.js";

const listed = ["PxIBWjiv3og", "SxdOUGdseq4", "k4UXEfZf3sc"] as const;

const props = TubeProps.cases.Index.make({
  cards: listed.map((id) => ({
    basis: "description",
    channel: "A channel",
    channelUrl: "https://www.youtube.com/@channel",
    checked: Schema.decodeSync(IsoDate)("2026-11-08"),
    durationSeconds: 60,
    href: watchUrl(id),
    id,
    published: Schema.decodeSync(IsoDate)("2024-01-01"),
    take: "A take.",
    theme: "effect",
    tier: "A",
    title: `Video ${id}`,
    url: watchUrl(id),
  })),
});

const clicks = Arbitrary.array(
  Arbitrary.schema(Schema.Union([Schema.Literals(listed), YoutubeVideoId])),
  { maxLength: 30 }
);

const PlayerEvent = Schema.Union([
  Schema.TaggedStruct("Click", {
    id: Schema.Union([Schema.Literals(listed), YoutubeVideoId]),
  }),
  Schema.TaggedStruct("Seek", {
    id: Schema.Union([Schema.Literals(listed), YoutubeVideoId]),
    seconds: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(100_000)
    ),
  }),
]);

const isListed = (id: string) => listed.some((candidate) => candidate === id);

it.effect.prop(
  "an agent seek plays that listed video from its time, and a later press starts from the top",
  {
    history: Arbitrary.array(Arbitrary.schema(PlayerEvent), { maxLength: 30 }),
  },
  ({ history }) =>
    Effect.gen(function* verifySeeking() {
      const story = yield* Story.make(Tube, props);
      let playing = Option.none<string>();
      let startAt = Option.none<number>();

      for (const event of history) {
        const step = Match.value(event).pipe(
          Match.tagsExhaustive({
            Click: ({ id }) => ({
              message: TubeMessage.ClickedPlay({ id }),
              start: Option.none<number>(),
            }),
            Seek: ({ id, seconds }) => ({
              message: TubeMessage.RequestedSeek({ id, seconds }),
              start: Option.some(seconds),
            }),
          })
        );

        story.send(step.message);

        if (isListed(event.id)) {
          story.resolve(HtmlCommand.Focus, { found: true });
          playing = Option.some(event.id);
          startAt = step.start;
        }

        expect(story.model.playing).toEqual(playing);
        expect(story.model.startAt).toEqual(startAt);
      }
    })
);

it.effect.prop(
  "the player shows the last listed video the reader pressed play on, and nothing before the first press",
  { history: clicks },
  ({ history }) =>
    Effect.gen(function* verifyPlayback() {
      const story = yield* Story.make(Tube, props);
      expect(story.model.playing).toEqual(Option.none());

      for (const [index, id] of history.entries()) {
        story.send(TubeMessage.ClickedPlay({ id }));

        if (listed.some((candidate) => candidate === id)) {
          story.resolve(HtmlCommand.Focus, { found: true });
        }

        const lastListed = history
          .slice(0, index + 1)
          .findLast((clicked) =>
            listed.some((candidate) => candidate === clicked)
          );

        expect(story.model.playing).toEqual(Option.fromNullishOr(lastListed));
      }
    })
);
