import { adjacent } from "@rat-stack/core/contracts";
import type { NodeValue, CafePersonSummary } from "@rat-stack/core/contracts";
import type { Html } from "effect/ui/html";

import { Message } from "../../client/all-stars-effect-ui/model.js";
import type { State, Props } from "../../client/all-stars-effect-ui/model.js";
import { glossaryProse } from "../../client/glossary.js";
import type { GlossaryLinksValue } from "../../client/glossary.js";
import { cafeStyles } from "../cafe/cafe.styles.js";
import { allStarsCopy, removalIssueUrl, removalPromise } from "../cafe/copy.js";
import { allStarsFeedRouter } from "../site-route.js";

type AllStarsHtml = Html.H<typeof Message.Type>;

type Person = typeof CafePersonSummary.Type;

const proseFor = (h: AllStarsHtml, links?: GlossaryLinksValue) =>
  glossaryProse(links, (label, href) => h.a.attr("href", href).children(label));

const externalLink = (h: AllStarsHtml, href: string, label: string) =>
  h.a.attrs({ href, rel: "noopener noreferrer" }).children(label);

const repositories = (h: AllStarsHtml, { repos }: Person) =>
  repos.length === 0
    ? []
    : [
        h.p(
          "Built: ",
          ...repos.flatMap((repo, index) => [
            ...(index === 0 ? [] : [", "]),
            externalLink(h, repo.source, repo.repo),
            ` (${repo.stars} stars)`,
          ])
        ),
      ];

const groups = {
  package: "Packages",
  project: "Directory",
  video: "Videos",
  page: "Reading",
  news: "News",
  profile: "Profiles",
  topic: "Topics",
} satisfies Partial<Record<NodeValue["kind"], string>>;

const connectionLink = (h: AllStarsHtml, url: string, label: string) =>
  url.startsWith("https://ratstack.sh/")
    ? h.a.attr("href", url.slice("https://ratstack.sh".length)).children(label)
    : externalLink(h, url, label);

const priority = (node: NodeValue) => {
  if (node.url.startsWith("https://ratstack.sh/")) {
    return 0;
  }

  return node.id.startsWith("entry:") ? 2 : 1;
};

const connections = (
  h: AllStarsHtml,
  community: Props["community"],
  person: Person
) => {
  const rows = adjacent(community, `profile:${person.id}`).toSorted(
    (left, right) => priority(left.node) - priority(right.node)
  );

  if (rows.length === 0) {
    return [];
  }

  const lines = Object.entries(groups).flatMap(([kind, heading]) => {
    const links = new Map<string, string>();

    for (const { node, edge } of rows) {
      if (node.kind === kind) {
        const url = kind === "topic" ? edge.evidence[0].url : node.url;
        links.set(url, node.label);
      }
    }

    return links.size === 0
      ? []
      : [
          h.p
            .class("text-[0.9375em]")
            .children(
              h.strong(heading),
              " ",
              ...[...links]
                .slice(0, 2)
                .flatMap(([url, label], index) => [
                  ...(index === 0 ? [] : [" · "]),
                  connectionLink(h, url, label),
                ])
            ),
        ];
  });

  return [
    ...lines,
    h.p
      .class(cafeStyles.meta)
      .children(
        h.a
          .attr("href", `${person.route}#relationships`)
          .children("Relationships and sources")
      ),
  ];
};

const cardView = (
  h: AllStarsHtml,
  prose: ReturnType<typeof proseFor>,
  community: Props["community"],
  person: Person
) =>
  h.li
    .key(person.id)
    .attr("id", `profile:${person.id}`)
    .class(cafeStyles.card)
    .children(
      h.img.class(cafeStyles.avatar).attrs({
        src: person.avatar,
        alt: "",
        width: "64",
        height: "64",
        loading: "lazy",
      }),
      h.h3(h.a.attr("href", person.route).children(person.name)),
      h.p(...prose(person.summary.text)),
      ...repositories(h, person),
      h.p
        .class(cafeStyles.meta)
        .children(
          externalLink(h, person.summary.source, "source"),
          `, checked ${person.summary.verified}`
        ),
      ...connections(h, community, person)
    );

const sectionView = (
  h: AllStarsHtml,
  prose: ReturnType<typeof proseFor>,
  community: Props["community"],
  heading: string,
  people: readonly Person[]
) =>
  people.length === 0
    ? []
    : [
        h.h2(heading),
        h.ul
          .class(cafeStyles.cards)
          .children(
            ...people.map((person) => cardView(h, prose, community, person))
          ),
      ];

export const view = (h: AllStarsHtml, props: Props, model: State) => {
  const prose = proseFor(h, props.glossary);
  const query = model.query.toLowerCase().trim();

  const people = props.people.filter((person) =>
    [
      person.name,
      person.id,
      ...person.handles.map((handle) => handle.handle),
      ...person.topics,
      ...person.packages,
      ...person.repos.map((repo) => repo.repo),
    ].some((field) => field.toLowerCase().includes(query))
  );

  return h.div(
    h.p(
      ...prose(allStarsCopy.intro),
      " ",
      h.a.attr("href", allStarsFeedRouter()).children(allStarsCopy.feedLabel),
      "."
    ),
    h.label(
      "Search people and channels ",
      h.input
        .attr("type", "search")
        .value(model.query)
        .on("input", ({ value }) => Message.Search({ query: value }))
    ),
    h.p
      .attrs({ "aria-live": "polite", role: "status" })
      .children(
        people.length === 1 ? "1 profile" : `${people.length} profiles`
      ),
    ...sectionView(
      h,
      prose,
      props.community,
      allStarsCopy.peopleHeading,
      people.filter((person) => person.kind === "person")
    ),
    ...sectionView(
      h,
      prose,
      props.community,
      allStarsCopy.channelsHeading,
      people.filter((person) => person.kind === "channel")
    ),
    h.p(
      "To be removed from this page, ",
      h.a.attr("href", removalIssueUrl(null)).children("open an issue"),
      ` in joelhooks/rat-stack. ${removalPromise}`
    )
  );
};
