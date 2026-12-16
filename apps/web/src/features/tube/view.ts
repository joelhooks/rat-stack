import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { glossaryProse } from "../../client/glossary.js";
import type { GlossaryLinksValue } from "../../client/glossary.js";
import {
  embedUrl,
  formatDuration,
  summaryLinks,
  thumbnailHeight,
  thumbnailUrl,
  thumbnailWidth,
  tubeThemes,
} from "../../client/tube/data.js";
import type { TubeThemeValue } from "../../client/tube/data.js";
import {
  activePlayer,
  TubeMessage,
  TubeProps,
} from "../../client/tube/effect-ui-model.js";
import type {
  SelectedVideo,
  TubeCard,
  TubePropsValue,
  TubeState,
  TubeVideoProps,
} from "../../client/tube/effect-ui-model.js";
import { checkedLabel, themeCopy, tierLabel, tubeCopy } from "./copy.js";
import { tubeStyles } from "./tube.styles.js";

type TubeHtml = Html.H<typeof TubeMessage.Type>;

type Playing = typeof TubeState.Type;

const proseFor = (h: TubeHtml, links?: GlossaryLinksValue) =>
  glossaryProse(links, (label, href) => h.a.attr("href", href).children(label));

const mediaView = (
  h: TubeHtml,
  { playing, seeks, startAt }: Playing,
  video: Pick<TubeCard, "id" | "title">
) =>
  Option.contains(playing, video.id)
    ? h.div
        .ref(activePlayer)
        .attrs({
          "aria-label": `Player: ${video.title}`,
          role: "group",
          tabindex: "-1",
        })
        .children(
          h.iframe
            .key(`${video.id}:${seeks}`)
            .attr("src", embedUrl(video.id, Option.getOrUndefined(startAt)))
            .attr("title", video.title)
            .attr(
              "allow",
              "autoplay; encrypted-media; fullscreen; picture-in-picture"
            )
            .attr("referrerpolicy", "strict-origin-when-cross-origin")
            .class(tubeStyles.frame)
        )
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

const cardView = (
  h: TubeHtml,
  prose: ReturnType<typeof proseFor>,
  playing: Playing,
  video: TubeCard
) =>
  h.li
    .key(video.id)
    .id(`video-${video.id}`)
    .class(tubeStyles.card)
    .children(
      mediaView(h, playing, video),
      h.h3
        .class(tubeStyles.title)
        .children(
          `${tierLabel(video.tier)}: `,
          h.a.attr("href", video.href).children(video.title)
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
      h.p.class(tubeStyles.take).children(...prose(video.take)),
      h.a
        .attr("href", video.url)
        .attr("rel", "noopener noreferrer")
        .children("Watch on YouTube")
    );

const themeView = (
  h: TubeHtml,
  prose: ReturnType<typeof proseFor>,
  playing: Playing,
  cards: readonly TubeCard[],
  theme: TubeThemeValue
) => {
  const videos = cards.filter((video) => video.theme === theme);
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
              .children(
                ...videos.map((video) => cardView(h, prose, playing, video))
              )
          ),
      ];
};

const summaryParagraph = (
  h: TubeHtml,
  prose: ReturnType<typeof proseFor>,
  text: string,
  video: SelectedVideo
) =>
  h.p.children(
    ...summaryLinks(text, video.page?.concepts ?? []).flatMap((part) =>
      part.route === undefined
        ? prose(part.text)
        : [h.a.attr("href", part.route).children(part.text)]
    )
  );

const videoView = (
  h: TubeHtml,
  prose: ReturnType<typeof proseFor>,
  playing: Playing,
  { selected: video, related }: TubeVideoProps
) =>
  h.div.children(
    mediaView(h, playing, video),
    h.p.children(
      h.a.attr("href", video.channelUrl).children(video.channel),
      ` · Published ${video.published} · ${formatDuration(video.durationSeconds)} · ${tierLabel(video.tier)} · ${themeCopy[video.theme].name}`
    ),
    h.p.children(h.a.attr("href", video.url).children("Watch on YouTube")),
    h.p.children(tubeCopy.disclosure),
    h.h2.children("Summary"),
    ...(video.page?.summary.map((paragraph) =>
      summaryParagraph(h, prose, paragraph, video)
    ) ?? []),
    h.h2.children("Section notes"),
    h.ul.children(
      ...(video.page?.sections.map(({ at, note }) =>
        h.li
          .key(`${at}:${note}`)
          .children(
            h.a
              .attr("href", `${video.url}&t=${at}s`)
              .children(formatDuration(at)),
            ": ",
            ...prose(note)
          )
      ) ?? [])
    ),
    h.h2.children("Key concepts"),
    (video.page?.concepts.length ?? 0) === 0 &&
      h.p.children("No matching wiki page yet."),
    h.ul.children(
      ...(video.page?.concepts.map(({ term, route }) =>
        h.li
          .key(`${route}:${term}`)
          .children(h.a.attr("href", route).children(term))
      ) ?? [])
    ),
    h.h2.children("Our take"),
    h.p.children(...prose(video.take)),
    h.h2.children("Related videos"),
    h.ul.children(
      ...related.map(({ id, href, title }) =>
        h.li.key(id).children(h.a.attr("href", href).children(title))
      )
    ),
    h.p.children(
      `Summary based on the transcript. Written ${video.page?.written ?? ""}.`
    )
  );

export const tubeView = (
  h: TubeHtml,
  props: TubePropsValue,
  playing: Playing
) => {
  const prose = proseFor(h, props.glossary);

  return TubeProps.match(props, {
    Index: ({ cards }) =>
      h.div.children(
        h.p.children(...prose(tubeCopy.intro)),
        ...tubeThemes.flatMap((theme) =>
          themeView(h, prose, playing, cards, theme)
        ),
        h.p.children(tubeCopy.disclosure)
      ),
    Video: (video) => videoView(h, prose, playing, video),
  });
};
