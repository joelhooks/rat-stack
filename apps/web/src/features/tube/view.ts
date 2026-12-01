import type { Html } from "@effect/ui/html";
import { Option } from "effect";

import {
  embedUrl,
  formatDuration,
  summaryLinks,
  thumbnailHeight,
  thumbnailUrl,
  thumbnailWidth,
  tubeThemes,
  videoPagePath,
} from "../../client/tube/data.js";
import type { TubeThemeValue, TubeVideoValue } from "../../client/tube/data.js";
import { TubeMessage } from "../../client/tube/effect-ui-model.js";
import type { TubeModel } from "../../client/tube/model.js";
import {
  checkedLabel,
  themeCopy,
  tierLabel,
  tubeCopy,
  tubeRoutePath,
} from "./copy.js";
import { tubeStyles } from "./tube.styles.js";

type TubeHtml = Html.H<typeof TubeMessage.Type>;

const mediaView = (h: TubeHtml, model: TubeModel, video: TubeVideoValue) =>
  Option.contains(model.playing, video.id)
    ? h.iframe
        .attr("src", embedUrl(video.id))
        .attr("title", video.title)
        .attr(
          "allow",
          "autoplay; encrypted-media; fullscreen; picture-in-picture"
        )
        .attr("referrerpolicy", "strict-origin-when-cross-origin")
        .class(tubeStyles.frame)
    : h.button
        .attr("type", "button")
        .on("click", TubeMessage.ClickedPlay({ id: video.id }))
        .attr("aria-label", `${tubeCopy.playLabel}: ${video.title}`)
        .class(tubeStyles.play)
        .children(
          h.img
            .attr("src", thumbnailUrl(video.id))
            .attr("alt", `Video thumbnail for ${video.title}`)
            .attr("width", String(thumbnailWidth))
            .attr("height", String(thumbnailHeight))
            .attr("loading", "lazy")
            .attr("decoding", "async")
            .attr("referrerpolicy", "no-referrer")
            .class(tubeStyles.thumbnail),
          h.span.class(tubeStyles.playLabel).children(`▶ ${tubeCopy.playLabel}`)
        );

const cardView = (h: TubeHtml, model: TubeModel, video: TubeVideoValue) =>
  h.li
    .key(video.id)
    .id(`video-${video.id}`)
    .class(tubeStyles.card)
    .children(
      mediaView(h, model, video),
      h.h3
        .class(tubeStyles.title)
        .children(
          h.span.class(tubeStyles.badge).children(tierLabel(video.tier)),
          h.a
            .attr(
              "href",
              video.page === undefined ? video.url : videoPagePath(video)
            )
            .children(video.title)
        ),
      h.p
        .class(tubeStyles.meta)
        .children(
          h.a
            .attr("href", video.channelUrl)
            .attr("rel", "noopener noreferrer")
            .children(video.channel),
          ` · ${formatDuration(video.durationSeconds)} · ${video.published.slice(0, 4)} · ${checkedLabel(video)}`
        ),
      h.p.class(tubeStyles.take).children(video.take),
      h.a
        .attr("href", video.url)
        .attr("rel", "noopener noreferrer")
        .children("Watch on YouTube")
    );

const themeView = (h: TubeHtml, model: TubeModel, theme: TubeThemeValue) => {
  const videos = model.videos.filter((video) => video.theme === theme);
  const anchor = `theme-${theme}`;

  return videos.length === 0
    ? []
    : [
        h.section
          .attr("aria-labelledby", anchor)
          .children(
            h.h2.id(anchor).children(themeCopy[theme].name),
            h.ul
              .class(tubeStyles.cards)
              .children(...videos.map((video) => cardView(h, model, video)))
          ),
      ];
};

const summaryParagraph = (h: TubeHtml, text: string, video: TubeVideoValue) =>
  h.p.children(
    ...summaryLinks(text, video).map((part) =>
      part.route === undefined
        ? part.text
        : h.a.attr("href", part.route).children(part.text)
    )
  );

const videoView = (h: TubeHtml, model: TubeModel, video: TubeVideoValue) =>
  h.div.children(
    h.p.children(
      h.a.attr("href", tubeRoutePath).children(`All ${tubeCopy.heading} videos`)
    ),
    mediaView(h, model, video),
    h.p.children(
      h.a.attr("href", video.channelUrl).children(video.channel),
      ` · Published ${video.published} · ${formatDuration(video.durationSeconds)} · ${tierLabel(video.tier)} · ${themeCopy[video.theme].name}`
    ),
    h.p.children(h.a.attr("href", video.url).children("Watch on YouTube")),
    h.p.children(tubeCopy.disclosure),
    h.h2.children("Summary"),
    ...(video.page?.summary.map((paragraph) =>
      summaryParagraph(h, paragraph, video)
    ) ?? []),
    h.h2.children("Section notes"),
    h.ul.children(
      ...(video.page?.sections.map(({ at, note }) =>
        h.li
          .key(String(at))
          .children(
            h.a
              .attr("href", `${video.url}&t=${at}s`)
              .children(formatDuration(at)),
            `: ${note}`
          )
      ) ?? [])
    ),
    h.h2.children("Key concepts"),
    (video.page?.concepts.length ?? 0) === 0 &&
      h.p.children("No matching wiki page yet."),
    h.ul.children(
      ...(video.page?.concepts.map(({ term, route }) =>
        h.li.key(route).children(h.a.attr("href", route).children(term))
      ) ?? [])
    ),
    h.h2.children("Our take"),
    h.p.children(video.take),
    h.h2.children("Related videos"),
    h.ul.children(
      ...model.videos.flatMap((related) =>
        related.id === video.id
          ? []
          : [
              h.li
                .key(related.id)
                .children(
                  h.a
                    .attr("href", videoPagePath(related))
                    .children(related.title)
                ),
            ]
      )
    ),
    h.p.children(
      `Summary based on the transcript. Written ${video.page?.written ?? ""}.`
    )
  );

export const tubeView = (h: TubeHtml, model: TubeModel) => {
  const selected = model.videos.find((video) =>
    Option.contains(model.selected, video.id)
  );

  return selected === undefined
    ? h.div.children(
        ...tubeThemes.flatMap((theme) => themeView(h, model, theme)),
        h.p.children(tubeCopy.disclosure)
      )
    : videoView(h, model, selected);
};
