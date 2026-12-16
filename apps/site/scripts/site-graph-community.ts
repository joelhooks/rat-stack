import {
  cafeNewsFile,
  cafePeopleFile,
  cafeProjectsFile,
} from "@rat-stack/core";
import type { IndexValue, EdgeValue } from "@rat-stack/core/community-graph";
import type { CafeDataValue } from "@rat-stack/core/contracts";
import { IsoDate } from "@rat-stack/core/contracts";
import type { SiteRelationValue } from "@rat-stack/core/site-graph";
import { Schema } from "effect";

import type { TubeVideoValue } from "../../web/src/client/tube/data.ts";
import { tubeDataPath } from "../../web/src/features/tube/copy.ts";
import type { PeerRows } from "./peers.ts";
import { origin } from "./site-graph-builder.ts";
import type { Builder } from "./site-graph-builder.ts";

export interface CommunityInputs {
  readonly news: CafeDataValue["news"];
  readonly community: IndexValue;
  readonly videos: readonly TubeVideoValue[];
  readonly peers: typeof PeerRows.Type;
}

const kinds: Record<EdgeValue["kind"], SiteRelationValue> = {
  repository: "repository",
  package: "package",
  topic: "topic",
  directory: "authored",
  news: "authored",
  "entry-news": "entry-news",
  video: "features",
  published: "published",
  garden: "related-topic",
  lore: "link",
  concept: "explained-by",
};

const fileFor = (edge: EdgeValue, basis: string) => {
  if (edge.kind === "garden") {
    return "apps/site/scripts/garden.ts";
  }

  if (
    edge.kind === "concept" ||
    (edge.kind === "published" && basis !== "YouTube channel") ||
    edge.from.startsWith("video:")
  ) {
    return tubeDataPath;
  }

  if (
    basis.endsWith("author handle") ||
    basis === "GitHub repository owner fallback"
  ) {
    return cafePeopleFile;
  }

  if (edge.to.startsWith("news:") || edge.from.startsWith("news:")) {
    return cafeNewsFile;
  }

  if (edge.to.startsWith("project:") || edge.from.startsWith("project:")) {
    return cafeProjectsFile;
  }

  return cafePeopleFile;
};

const collectPeers = (graph: Builder, peers: CommunityInputs["peers"]) => {
  for (const peer of peers) {
    const id = `repo:${peer.repo.toLowerCase()}`;
    const url = graph.resolve(id)?.url ?? `https://github.com/${peer.repo}`;
    graph.add(
      {
        id,
        kind: "repo",
        label: peer.repo,
        url,
        peer: {
          tier: peer.tier,
          reason: peer.reason,
          checked: Schema.decodeSync(IsoDate)(peer.checked),
          url: `${url}/tree/${peer.commit}`,
        },
      },
      [url]
    );
    graph.connect("/resources/peers", id, "lists", {
      url,
      label: peer.repo,
      basis: "Peer roster",
      sourcePath: ".brain/data/peers.json",
      locator: peer.repo,
      checked: Schema.decodeSync(IsoDate)(peer.checked),
    });
  }
};

const collectNodes = (graph: Builder, community: IndexValue) => {
  for (const node of Object.values(community.nodes)) {
    if (node.kind === "page") {
      continue;
    }

    if (
      node.id.startsWith("entry:") &&
      community.nodes[`news:${node.url}`] !== undefined
    ) {
      graph.alias(node.id, `news:${node.url}`);
      continue;
    }

    const route =
      node.url.startsWith(`${origin}/`) &&
      ["video", "profile"].includes(node.kind)
        ? node.url.slice(origin.length)
        : undefined;

    const keys = ["repo", "package"].includes(node.kind) ? [node.url] : [];

    if (node.kind === "video") {
      keys.push(node.id.slice(6));
    }

    graph.add(route === undefined ? node : { ...node, routePath: route }, keys);
  }
};

export const collectCommunity = (
  graph: Builder,
  { community, peers, videos, news }: CommunityInputs
) => {
  const ownerRows = new Set(
    news
      .filter((row) => row.author.github === null && row.author.x === null)
      .map((row) => `news:${row.url}`)
  );

  const publishers = new Map<string, string>();

  collectNodes(graph, community);
  collectPeers(graph, peers);

  for (const edge of community.edges) {
    if (
      edge.kind === "lore" ||
      (edge.kind === "garden" && !edge.from.startsWith("topic:"))
    ) {
      continue;
    }

    if (edge.kind === "published") {
      publishers.set(edge.to, edge.from);
    }

    const owner = edge.kind === "news" && ownerRows.has(edge.to);
    const from = edge.kind === "video" ? edge.to : edge.from;
    const to = edge.kind === "video" ? edge.from : edge.to;

    for (const item of edge.evidence) {
      graph.connect(from, to, owner ? "repository-owner" : kinds[edge.kind], {
        ...item,
        sourcePath: fileFor(edge, item.basis),
        locator: `${edge.from} / ${edge.kind} / ${edge.to}`,
      });
    }
  }

  for (const video of videos) {
    const target = `video:${video.url}`;
    const channel = `channel:${video.channelUrl}`;
    const publisher = publishers.get(target);

    if (publisher === undefined) {
      graph.add(
        {
          id: channel,
          kind: "channel",
          label: video.channel,
          url: video.channelUrl,
        },
        [video.channelUrl]
      );
      graph.connect(channel, target, "published", {
        url: video.url,
        label: video.channel,
        basis: "RatTube channel",
        checked: video.checked,
        sourcePath: tubeDataPath,
        locator: `videos[${video.id}].channelUrl`,
      });
    } else {
      graph.alias(channel, publisher);
      graph.alias(video.channelUrl, publisher);
    }
  }
};
