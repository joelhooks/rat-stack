import { Option } from "effect";

import { isTubeVideoPath } from "../../../site/src/tube-routes.js";
import type { ReaderPageProps } from "../client/reader-effect-ui/model.js";
import { ReaderNode } from "../client/reader-node.js";
import type { ReaderPageFlags } from "../client/reader/model.js";
import { videoPagePath } from "../client/tube/data.js";
import { TubeProps } from "../client/tube/effect-ui-model.js";
import type { TubePropsValue } from "../client/tube/effect-ui-model.js";
import type { TubeModel } from "../client/tube/model.js";

const tubeProps = ({
  selected,
  videos,
  glossary,
}: TubeModel): TubePropsValue => {
  const links = glossary === undefined ? {} : { glossary };
  const video = videos.find(({ id }) => Option.contains(selected, id));

  if (video === undefined) {
    return TubeProps.cases.Index.make({
      ...links,
      cards: videos.map(({ page, ...card }) => ({
        ...card,
        href: page === undefined ? card.url : videoPagePath(card),
      })),
    });
  }

  return TubeProps.cases.Video.make({
    ...links,
    related: videos.flatMap((candidate) => {
      const { id, title, url } = candidate;
      const path = videoPagePath(candidate);

      return id === video.id
        ? []
        : [{ href: isTubeVideoPath(path) ? path : url, id, title }];
    }),
    selected: video,
  });
};

export const readerProps = (flags: ReaderPageFlags): ReaderPageProps => {
  const { path, sourcePath, status } = flags.page;

  return {
    showAgentGuide: flags.page.metadata.discoveryLinks.some(
      (link) => link.rel === "describedby" && link.href === "/llms.txt"
    ),
    bibliography: flags.bibliography,
    breadcrumb: flags.breadcrumb,
    copyPrompts: flags.copyPrompts,
    heading: flags.heading,
    newsTitle: flags.newsTitle,
    nodes: Option.getOrElse(flags.bodyNodes, () => [
      ReaderNode.Element({
        attributes: [],
        children: [ReaderNode.Text({ value: flags.heading })],
        tag: "h1",
      }),
    ]),
    origin: flags.origin,
    page: { path, sourcePath, status },
    references: flags.references,
    tube: flags.tube.pipe(Option.map(tubeProps)),
  };
};
