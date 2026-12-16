import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { DomUtils, parseDocument } from "htmlparser2";

import { readerTubeFlags } from "../../site/scripts/reader-tube-flags.ts";
import { readerWebsiteRoutes } from "../../site/src/reader-website.js";
import { tubePagePath } from "../../site/src/security.js";
import { ReaderFlags } from "../src/client/reader/model.js";
import { thumbnailUrl, tubeTiers } from "../src/client/tube/data.js";
import { checkedLabel, tubeRoutePath } from "../src/features/tube/copy.js";
import { isReaderRoutePath } from "../src/reader-routes.js";
import { renderEffectUiReader } from "../src/server/reader-effect-ui-page.js";

const htmlText = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

it.effect("/tube prerenders every ranked video as a link with no player", () =>
  Effect.gen(function* renderTube() {
    expect(isReaderRoutePath(tubeRoutePath)).toBe(true);
    expect(readerWebsiteRoutes).toContain(tubeRoutePath);
    expect(tubePagePath).toBe(tubeRoutePath);

    const flags = yield* Schema.decodeUnknownEffect(ReaderFlags)(
      yield* readerTubeFlags("https://ratstack.sh")
    );

    expect(flags.page.path).toBe(tubeRoutePath);

    const videos = Option.match(flags.tube, {
      onNone: () => [],
      onSome: (tube) => tube.videos,
    });

    expect(videos.length).toBeGreaterThanOrEqual(30);

    expect(videos.map((video) => tubeTiers.indexOf(video.tier))).toEqual(
      videos
        .map((video) => tubeTiers.indexOf(video.tier))
        .toSorted((left, right) => left - right)
    );

    const rendered = yield* renderEffectUiReader(flags, {
      entryScript: "/assets/reader.js",
      modulePreloads: [],
      stylesheets: [],
    });

    expect(rendered.html).not.toContain("<iframe");

    const text = DomUtils.textContent(parseDocument(rendered.html));

    for (const video of videos) {
      expect(rendered.html).toContain(`href="${htmlText(video.url)}"`);
      expect(rendered.html).toContain(`src="${thumbnailUrl(video.id)}"`);
      expect(text).toContain(video.take);
      expect(rendered.html).toContain(htmlText(checkedLabel(video)));
    }
  }).pipe(Effect.provide(NodeServices.layer))
);
