import {
  allStarsRoute,
  authorEvidence,
  matchingHandles,
} from "@rat-stack/core/cafe-people";
import { CommunityIndex } from "@rat-stack/core/community-graph";
import type {
  CommunityEvidence,
  EdgeValue,
  NodeValue,
} from "@rat-stack/core/community-graph";
import { IsoDate } from "@rat-stack/core/contracts";
import type { CafeDataValue } from "@rat-stack/core/contracts";
import { Effect, Predicate, Schema } from "effect";

import type { TubeVideoValue } from "../../web/src/client/tube/data.ts";
import { violation } from "./content-error.ts";
import { byTopic, reviews } from "./garden.ts";
import type { PeerRows } from "./peers.ts";
import { contentLinkHrefs } from "./svx-ast.ts";

const site = "https://ratstack.sh";

type Evidence = typeof CommunityEvidence.Type;

interface Source {
  readonly source: string;
  readonly verified: NonNullable<Evidence["checked"]>;
}

const citation = (source: Source, label: string, basis: string): Evidence => ({
  url: source.source,
  label,
  basis,
  checked: source.verified,
});

interface Inputs {
  readonly cafe: CafeDataValue;
  readonly videos: readonly TubeVideoValue[];
  readonly routes: ReadonlyMap<string, string>;
  readonly peers: typeof PeerRows.Type;
  readonly lore: readonly {
    readonly group: string;
    readonly routePath: string;
    readonly text: string;
  }[];
  readonly titles: ReadonlyMap<string, string>;
}

export const buildCommunity = Effect.fn("buildCommunity")(
  function* buildCommunity({
    cafe,
    videos,
    routes,
    peers,
    lore,
    titles,
  }: Inputs) {
    const nodes = new Map<string, NodeValue>();
    const edges = new Map<string, EdgeValue>();

    const add = (node: NodeValue) => {
      if (!nodes.has(node.id)) {
        nodes.set(node.id, node);
      }

      return node.id;
    };

    const connect = (
      from: string,
      to: string,
      kind: EdgeValue["kind"],
      source: Evidence
    ) => {
      const key = JSON.stringify([from, to, kind]);
      const edge = edges.get(key);

      if (edge === undefined) {
        edges.set(key, { from, to, kind, evidence: [source] });
      } else if (
        !edge.evidence.some(
          (item) =>
            item.url === source.url &&
            item.label === source.label &&
            item.basis === source.basis &&
            item.checked === source.checked
        )
      ) {
        edges.set(key, { ...edge, evidence: [...edge.evidence, source] });
      }
    };

    const page = (route: string) =>
      add({
        id: `page:${route}`,
        kind: "page",
        label: titles.get(route) ?? route,
        url: site + route,
      });

    const topic = (label: string) =>
      add({
        id: `topic:${label}`,
        kind: "topic",
        label,
        url: `${site}/community#${encodeURIComponent(`topic:${label}`)}`,
      });

    const repository = (label: string) =>
      add({
        id: `repo:${label.toLowerCase()}`,
        kind: "repo",
        label,
        url: `https://github.com/${label}`,
      });

    const videoNode = (url: string, label: string) => {
      const route = routes.get(url);

      return add({
        id: `video:${url}`,
        kind: "video",
        label,
        url: route === undefined ? url : site + route,
      });
    };

    const profiles = new Map<string, string>();

    const addProfiles = () => {
      for (const person of cafe.people) {
        const route = allStarsRoute(person.id);

        const profile = add({
          id: `profile:${person.id}`,
          kind: "profile",
          label: person.name,
          url: site + route,
        });

        profiles.set(route, profile);

        for (const repo of person.repos) {
          const target = repository(repo.repo);
          connect(
            profile,
            target,
            "repository",
            citation(repo, repo.repo, "Profile repository")
          );

          for (const pkg of repo.packages) {
            const packageId = add({
              id: `package:${pkg.name}`,
              kind: "package",
              label: pkg.name,
              url: `https://www.npmjs.com/package/${pkg.name}`,
            });

            connect(
              target,
              packageId,
              "package",
              citation(pkg, pkg.name, "Repository package")
            );
            connect(
              profile,
              packageId,
              "package",
              citation(pkg, pkg.name, `Listed under ${repo.repo}`)
            );
          }
        }

        for (const fact of person.topics) {
          const target = topic(fact.topic);
          connect(
            profile,
            target,
            "topic",
            citation(fact, fact.topic, "Profile topic")
          );

          for (const { to } of byTopic(route, fact.topic)) {
            connect(target, page(to), "garden", {
              url: site + to,
              label: fact.topic,
              basis: "Garden topic guide",
            });
          }
        }

        for (const video of person.videos) {
          connect(
            profile,
            videoNode(video.url, video.title),
            "video",
            citation(video, video.title, "Profile video")
          );
        }

        if (person.entry.kind === "news") {
          for (const url of person.entry.rows) {
            const target = add({
              id: `entry:${url}`,
              kind: "news",
              label: `Historical entry · ${new URL(url).hostname}`,
              url,
            });

            connect(profile, target, "entry-news", {
              url,
              label: person.name,
              basis: "Original profile entry",
            });
          }
        }
      }
    };

    addProfiles();

    const addListings = () => {
      for (const row of [...cafe.projects, ...cafe.news]) {
        const news = "kind" in row;
        const kind = news ? "news" : "project";
        const repo = row.repo === null ? undefined : repository(row.repo);

        const base: NodeValue = {
          id: `${kind}:${row.url}`,
          kind,
          label: row.title,
          url: row.url,
        };

        const target = add(repo === undefined ? base : { ...base, repo });

        const evidence = {
          url: row.source,
          label: row.title,
          basis: news ? "News row" : "Directory listing",
        };

        if (repo !== undefined) {
          connect(target, repo, "repository", evidence);
        }

        if (news && row.interest !== undefined) {
          connect(target, topic(row.interest.topic), "topic", evidence);
        }

        for (const person of cafe.people) {
          const profile = `profile:${person.id}`;
          const relation = news ? "news" : "directory";

          for (const match of authorEvidence(person, row, news)) {
            connect(profile, target, relation, {
              ...evidence,
              basis: `${match.basis} · ${match.label}`,
            });
            connect(profile, target, relation, match);
          }
        }
      }
    };

    addListings();

    const addVideos = () => {
      for (const video of videos) {
        const target = videoNode(video.url, video.title);

        const evidence = {
          url: video.url,
          label: video.title,
          checked: video.checked,
        };

        connect(target, topic(video.theme), "topic", {
          ...evidence,
          basis: "RatTube theme",
        });

        for (const concept of video.page?.concepts ?? []) {
          connect(target, page(concept.route), "concept", {
            ...evidence,
            label: concept.term,
            basis: "RatTube concept",
          });
        }

        const channel = new URL(video.channelUrl);

        const handle = ["www.youtube.com", "youtube.com"].includes(
          channel.hostname
        )
          ? /^\/(?<handle>@[^/]+)\/?$/u.exec(channel.pathname)?.groups?.handle
          : undefined;

        for (const person of cafe.people) {
          for (const match of matchingHandles(
            person,
            "youtube",
            handle ?? video.channelUrl
          )) {
            const profile = `profile:${person.id}`;
            connect(profile, target, "published", {
              ...evidence,
              basis: `Published by ${video.channel}`,
            });
            connect(
              profile,
              target,
              "published",
              citation(match, match.handle, "YouTube channel")
            );
          }
        }
      }
    };

    addVideos();

    for (const peer of peers) {
      const id = `repo:${peer.repo.toLowerCase()}`;
      const node = nodes.get(id);

      if (node !== undefined) {
        const checked = yield* Schema.decodeEffect(IsoDate)(peer.checked);
        nodes.set(id, {
          ...node,
          peer: {
            checked,
            reason: peer.reason,
            tier: peer.tier,
            url: `${node.url}/tree/${peer.commit}`,
          },
        });
      }
    }

    for (const review of reviews) {
      for (const { target, label, kind } of review.connections) {
        const profile = Predicate.isString(target)
          ? profiles.get(target)
          : undefined;

        if (profile !== undefined) {
          const checked = yield* Schema.decodeEffect(IsoDate)(review.reviewed);
          connect(page(review.route), profile, "garden", {
            url: site + review.route,
            label,
            basis: kind,
            checked,
          });
        }
      }
    }

    const addLore = () => {
      for (const item of lore) {
        if (item.group !== "person") {
          continue;
        }

        for (const href of contentLinkHrefs(item.text, false)) {
          const link = new URL(href.replace("__RATSTACK_ORIGIN__", site), site);

          const profile =
            link.origin === site ? profiles.get(link.pathname) : undefined;

          if (profile !== undefined) {
            connect(page(item.routePath), profile, "lore", {
              url: site + item.routePath,
              label: titles.get(item.routePath) ?? item.routePath,
              basis: "Explicit profile link",
            });
          }
        }
      }
    };

    addLore();

    const adjacency = new Map(
      [...nodes.keys()].map((key): [string, number[]] => [key, []])
    );

    const rows = [...edges.values()];

    for (const [index, edge] of rows.entries()) {
      for (const endpoint of [edge.from, edge.to]) {
        const indices = adjacency.get(endpoint);

        if (indices === undefined) {
          return yield* violation(
            `Unknown community endpoint ${endpoint}.`,
            "Every citation needs two public nodes.",
            "check `apps/site/scripts/community-graph.ts`."
          );
        }

        indices.push(index);
      }
    }

    return yield* Schema.decodeEffect(CommunityIndex)({
      nodes: Object.fromEntries(nodes),
      edges: rows,
      adjacency: Object.fromEntries(adjacency),
    });
  }
);
