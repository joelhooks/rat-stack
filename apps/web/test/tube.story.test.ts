import { Story } from "@effect/ui/testing";
import { expect, it } from "@effect/vitest";
import { IsoDate } from "@rat-stack/core/contracts";
import { Effect, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { Tube } from "../src/client/tube/component.js";
import { watchUrl, YoutubeVideoId } from "../src/client/tube/data.js";
import { TubeMessage } from "../src/client/tube/effect-ui-model.js";
import type { TubeProps } from "../src/client/tube/effect-ui-model.js";

const listed = ["PxIBWjiv3og", "SxdOUGdseq4", "k4UXEfZf3sc"] as const;

const props: typeof TubeProps.Type = {
  selected: Option.none(),
  videos: listed.map((id) => ({
    basis: "description",
    channel: "A channel",
    channelUrl: "https://www.youtube.com/@channel",
    checked: Schema.decodeSync(IsoDate)("2026-11-08"),
    durationSeconds: 60,
    id,
    slug: `video-talk-${id.toLowerCase().replaceAll(/[^a-z0-9]/gu, "-")}`,
    published: Schema.decodeSync(IsoDate)("2024-01-01"),
    take: "A take.",
    theme: "effect",
    tier: "A",
    title: `Video ${id}`,
    url: watchUrl(id),
  })),
};

const clicks = Arbitrary.array(
  Arbitrary.schema(Schema.Union([Schema.Literals(listed), YoutubeVideoId])),
  { maxLength: 30 }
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

        const lastListed = history
          .slice(0, index + 1)
          .findLast((clicked) =>
            listed.some((candidate) => candidate === clicked)
          );

        expect(story.model.playing).toEqual(Option.fromNullishOr(lastListed));
      }
    })
);
