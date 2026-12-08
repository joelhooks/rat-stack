import { pageTool } from "@rat-stack/capability/web-mcp";
import type { PageTool } from "@rat-stack/capability/web-mcp";
import {
  backlinksContract,
  currentVideoContract,
  learnCardContract,
  mentionsContract,
  neighborsContract,
  readContract,
  SeekOutOfRange,
  seekVideoContract,
} from "@rat-stack/core/contracts";
import { Effect, Option, Schema } from "effect";

import { TubeProps, tubeSeekEvent } from "./tube/effect-ui-model.js";
import type { SelectedVideo, TubeSeekDetail } from "./tube/effect-ui-model.js";

export interface ReaderPageFacts {
  readonly path: string;
  readonly declared: readonly string[];
  readonly video: Option.Option<SelectedVideo>;
}

export const noPageFacts: ReaderPageFacts = {
  declared: [],
  path: "/",
  video: Option.none(),
};

const loreRoute =
  /^\/(?<section>lore|systems)\/(?<slug>[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

const skillRoute = /^\/skills\/(?<name>[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

export const learnCardId = (path: string) => {
  const lore = loreRoute.exec(path)?.groups;

  if (lore?.slug !== undefined) {
    return Option.some(
      `${lore.section === "systems" ? "system" : "lore"}.${lore.slug}`
    );
  }

  const skill = skillRoute.exec(path)?.groups?.name;

  return skill === undefined ? Option.none() : Option.some(`skill.${skill}`);
};

export const readerPageTools = (path: string) => {
  const slug = loreRoute.exec(path)?.groups?.slug;

  const read = pageTool(readContract, {
    bound: { id: path },
    description: `Read this page (${path}) as Markdown, with its title and description.`,
    name: "page.read",
  });

  if (slug === undefined) {
    return skillRoute.test(path) ? [read] : [];
  }

  return [
    read,
    pageTool(backlinksContract, {
      bound: { slug },
      description: `List the pages that link to or mention this page (${path}).`,
      name: "page.backlinks",
    }),
    pageTool(neighborsContract, {
      bound: { slug },
      description: `List lore pages one or two graph hops from this page (${path}).`,
      name: "page.neighbors",
    }),
    pageTool(mentionsContract, {
      bound: { slug },
      description: `Find unlinked mentions of this page (${path}) on other pages, with excerpts.`,
      name: "page.mentions",
    }),
  ];
};

export const learnCardPageTool = (path: string, id: string) =>
  pageTool(learnCardContract, {
    bound: { id },
    description: `Read the learn-mode concept card for this page (${path}) at a depth: line, paragraph, or walkthrough. Its id, ${id}, is the one learnRecord takes. A page outside the learn deck answers that the id is unknown.`,
    name: "page.learnCard",
  });

export const tubePageTools: readonly PageTool<
  typeof currentVideoContract | typeof seekVideoContract
>[] = [
  pageTool(currentVideoContract, {
    bound: {},
    description:
      "Read the RatTube video on this page: title, channel, length, our take, summary, and section notes with their start times in seconds.",
    name: "page.video",
  }),
  pageTool(seekVideoContract, {
    bound: {},
    description:
      "Play the video on this page from a time in seconds, such as a section's start time from page.video. It changes only what the person's player shows.",
    name: "page.seek",
  }),
];

export const tubeInvokers = (
  video: SelectedVideo,
  seek: (detail: typeof TubeSeekDetail.Type) => void
) => ({
  currentVideo: () =>
    Effect.succeed({
      channel: video.channel,
      channelUrl: video.channelUrl,
      durationSeconds: video.durationSeconds,
      id: video.id,
      published: video.published,
      sections:
        video.page?.sections.map(({ at, note }) => ({ at, note })) ?? [],
      summary: video.page?.summary ?? [],
      take: video.take,
      theme: video.theme,
      tier: video.tier,
      title: video.title,
      url: video.url,
    }),
  seekVideo: ({ seconds }: { readonly seconds: number }) =>
    seconds < video.durationSeconds
      ? Effect.sync(() => {
          seek({ id: video.id, seconds });

          return { id: video.id, seconds };
        })
      : Effect.fail(
          new SeekOutOfRange({
            durationSeconds: video.durationSeconds,
            message: `This video is ${video.durationSeconds} seconds long; ask for a time before that.`,
            seconds,
          })
        ),
});

const decodeHandoffVideo = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      props: Schema.Struct({ tube: TubeProps.cases.Video }),
    })
  )
);

export const pagePath = (pathname: string) =>
  pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;

export const pageFacts = (page: Document): ReaderPageFacts => {
  const path = pagePath(page.location.pathname);

  return {
    declared: [...page.querySelectorAll("form[toolname]")].flatMap((form) => {
      const name = form.getAttribute("toolname");

      return name === null ? [] : [name];
    }),
    path,
    video: path.startsWith("/tube/")
      ? Option.map(
          decodeHandoffVideo(
            page.querySelector("#reader-effect-ui-handoff")?.textContent ?? ""
          ),
          ({ props: { tube } }) => tube.selected
        )
      : Option.none(),
  };
};

export const dispatchSeek =
  (page: Document) => (detail: typeof TubeSeekDetail.Type) => {
    page.dispatchEvent(new CustomEvent(tubeSeekEvent, { detail }));
  };
