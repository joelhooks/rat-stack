import { adjacent } from "@rat-stack/core/contracts";
import type { NodeValue, CafePersonSummary } from "@rat-stack/core/contracts";
import type { Html } from "effect/ui/html";

import { Message } from "../../client/all-stars-effect-ui/model.js";
import type { State, Props } from "../../client/all-stars-effect-ui/model.js";
import { cafeStyles } from "../cafe/cafe.styles.js";
import { allStarsCopy, removalIssueUrl, removalPromise } from "../cafe/copy.js";
import { allStarsFeedRouter } from "../site-route.js";

type AllStarsHtml = Html.H<typeof Message.Type>;

type Person = typeof CafePersonSummary.Type;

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

const cardView = (h: AllStarsHtml, person: Person) =>
  h.li
    .key(person.id)
    .class(cafeStyles.card)
    .children(
      h.img.class(cafeStyles.avatar).attrs({
        src: person.avatar,
        alt: "",
        width: "64",
        height: "64",
        loading: "lazy",
      }),
      h.div(
        h.h3(h.a.attr("href", person.route).children(person.name)),
        h.button
          .class("community-pivot")
          .on("click", Message.Pivot({ id: `profile:${person.id}` }))
          .children(`Explore ${person.name}`),
        h.p(person.summary.text),
        ...repositories(h, person),
        h.p
          .class(cafeStyles.meta)
          .children(
            externalLink(h, person.summary.source, "source"),
            `, checked ${person.summary.verified}`
          )
      )
    );

const sectionView = (
  h: AllStarsHtml,
  heading: string,
  people: readonly Person[]
) =>
  people.length === 0
    ? []
    : [
        h.h2(heading),
        h.ul
          .class(cafeStyles.cards)
          .children(...people.map((person) => cardView(h, person))),
      ];

const forwardNames = {
  repository: "Repositories",
  package: "Packages",
  topic: "Topics",
  directory: "Directory listings",
  news: "News",
  "entry-news": "Historical entries",
  video: "Profile videos",
  published: "Channel publications",
  garden: "Garden links",
  lore: "Lore links",
  concept: "Concepts",
};

const reverseNames = {
  repository: "Profiles and listings",
  package: "Profiles and repositories",
  topic: "Tagged items",
  directory: "Matching profiles",
  news: "Matching profiles",
  "entry-news": "Original profiles",
  video: "Linked profiles",
  published: "Publishers",
  garden: "Garden references",
  lore: "Lore pages",
  concept: "RatTube videos",
};

const nodeLink = (h: AllStarsHtml, node: NodeValue) =>
  h.a
    .attr("href", node.url)
    .children(
      node.kind === "repo" || node.kind === "package"
        ? h.code(node.label)
        : node.label
    );

const rail = (h: AllStarsHtml) =>
  h.svg
    .class("community-rail")
    .attrs<Record<string, string>>({ focusable: "false" })
    .attrs({
      viewBox: "0 0 24 24",
      "aria-hidden": "true",

      width: "24",
      height: "24",
    })
    .children(
      h.path.attrs({ d: "M0 12H24", stroke: "currentColor", fill: "none" })
    );

const explorer = (h: AllStarsHtml, { community }: Props, model: State) => {
  const selected = community.nodes[model.selectedNodeId];

  if (selected === undefined) {
    return [];
  }

  const rows = adjacent(community, selected.id);
  const relations = [...new Set(rows.map((row) => row.edge.kind))];

  const labelFor = (relation: keyof typeof forwardNames) =>
    rows.some(
      (row) => row.edge.kind === relation && row.edge.from === selected.id
    )
      ? forwardNames[relation]
      : reverseNames[relation];

  const branch = rows.filter((row) => row.edge.kind === model.expandedRelation);

  const inspected = branch.find(
    (row) => row.node.id === model.selectedEvidenceId
  );

  return [
    h.section
      .class("community-explorer")
      .attrs({ "aria-label": "Community relationships" })
      .children(
        h.nav.attr("aria-label", "Exploration history").children(
          h.button.on("click", Message.Reset()).children("Reset"),
          ...(model.history.length === 0
            ? []
            : [h.button.on("click", Message.Back()).children("Back")]),
          ...model.history.flatMap((id) => {
            const previous = community.nodes[id];

            return previous === undefined
              ? []
              : [
                  h.button
                    .on("click", Message.Pivot({ id }))
                    .children(previous.label),
                  " › ",
                ];
          }),
          h.strong(selected.label)
        ),
        h.div.class("community-columns").children(
          h.div(
            h.h2
              .attrs({ id: "community-selection", tabindex: "-1" })
              .children(nodeLink(h, selected)),
            h.p(selected.kind),
            ...(selected.peer === undefined
              ? []
              : [
                  h.p(
                    h.a
                      .attr("href", selected.peer.url)
                      .children(`Peer ${selected.peer.tier}`),
                    ` · checked ${selected.peer.checked} · ${
                      selected.peer.reason
                    }`
                  ),
                ])
          ),
          rail(h),
          h.div(
            h.h3("Relationships"),
            h.ul(
              ...relations.map((relation) =>
                h.li.key(relation).children(
                  h.button
                    .attrs({
                      "aria-expanded":
                        model.expandedRelation === relation ? "true" : "false",
                      "aria-controls": "community-branch",
                    })
                    .on("click", Message.Expand({ relation }))
                    .children(
                      `${labelFor(relation)} (${
                        rows.filter((row) => row.edge.kind === relation).length
                      })`
                    )
                )
              )
            )
          ),
          rail(h),
          h.div.attr("id", "community-branch").children(
            h.h3(
              model.expandedRelation === null
                ? "Choose a relationship"
                : labelFor(model.expandedRelation)
            ),
            h.ul(
              ...branch.map(({ node }) => {
                const repo =
                  node.kind === "project" && node.repo !== undefined
                    ? community.nodes[node.repo]
                    : undefined;

                return h.li.key(node.id).children(
                  nodeLink(h, node),
                  ...(repo === undefined
                    ? []
                    : [
                        " · ",
                        h.button
                          .on("click", Message.Pivot({ id: repo.id }))
                          .children(h.code(repo.label)),
                      ]),
                  h.div(
                    h.button
                      .on("click", Message.Pivot({ id: node.id }))
                      .children(`Explore ${node.label}`),
                    h.button
                      .attrs({
                        "aria-expanded":
                          model.selectedEvidenceId === node.id
                            ? "true"
                            : "false",
                      })
                      .on("click", Message.Inspect({ id: node.id }))
                      .children("Evidence")
                  )
                );
              })
            )
          )
        ),
        ...(inspected === undefined
          ? []
          : [
              h.section
                .class("community-evidence")
                .children(
                  h.h3(`Evidence · ${inspected.node.label}`),
                  h.ul(
                    ...inspected.edge.evidence.map((item) =>
                      h.li
                        .key(JSON.stringify(item))
                        .children(
                          h.strong(item.basis),
                          ` · ${item.label}${
                            item.checked === undefined
                              ? ""
                              : ` · checked ${item.checked}`
                          }`,
                          h.div(externalLink(h, item.url, item.url))
                        )
                    )
                  )
                ),
            ])
      ),
  ];
};

export const view = (h: AllStarsHtml, props: Props, model: State) => {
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
      allStarsCopy.intro,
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
        `${people.length} profiles · ${
          adjacent(props.community, model.selectedNodeId).length
        } relationships for ${
          props.community.nodes[model.selectedNodeId]?.label ?? "this selection"
        }`
      ),
    ...explorer(h, props, model),
    ...sectionView(
      h,
      allStarsCopy.peopleHeading,
      people.filter((person) => person.kind === "person")
    ),
    ...sectionView(
      h,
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
