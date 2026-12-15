import { profileForNewsRow } from "@rat-stack/core/cafe-people";
import { adjacent } from "@rat-stack/core/community-graph";
import type { IndexValue } from "@rat-stack/core/community-graph";
import {
  cafeDomain,
  cafeLetterInitial,
  githubProfileUrl,
  rankCafeNews,
  sortCafeNewsNewest,
  sortCafeProjects,
  verifiedLetters,
  xProfileUrl,
} from "@rat-stack/core/contracts";
import type {
  CafeAuthor,
  CafeDataValue,
  CafeNewsItemValue,
  CafeNewsRowValue,
  CafePeopleList,
  CafePersonSummary,
  CafeProfileValue,
  CafeProjectValue,
} from "@rat-stack/core/contracts";
import { Option } from "effect";
import { absurd } from "effect/Function";

import {
  allStarsCopy,
  allStarsTools,
  cafeSubmissionPrompt,
  directoryCopy,
  handleLabels,
  letterNames,
  newsCopy,
  newsKindLabels,
  sortRules,
  sortRulesLead,
  sortSignals,
  sortSignalsLead,
  removalLine,
  sortSources,
  threadCounts,
} from "../../web/src/features/cafe/copy.ts";
import {
  newsOrder,
  otherNewsOrder,
} from "../../web/src/features/cafe/news-order.ts";
import { cafeSubmissionGuide } from "../src/agent-guide.ts";

const submissionSource = [
  "<HumanOnly>",
  cafeSubmissionPrompt,
  "</HumanOnly>",
  "",
  "<AgentOnly>",
  cafeSubmissionGuide("https://ratstack.sh"),
  "</AgentOnly>",
].join("\n\n");

const linkText = (value: string) => value.replaceAll(/[[\]]/gu, "");

const authorMarkdown = (author: typeof CafeAuthor.Type, fallback: string) => {
  if (author.github !== null) {
    return `[${linkText(author.github)}](${githubProfileUrl(author.github)})`;
  }

  if (author.x !== null) {
    return `[@${author.x}](${xProfileUrl(author.x)})`;
  }

  return fallback;
};

const threadMarkdown = (item: CafeNewsItemValue) =>
  item.kind === "thread"
    ? [
        `   ${threadCounts(item.engagement.replies, item.engagement.participants)}`,
        ...item.topReplies
          .slice(0, 3)
          .map(
            (reply) =>
              `   - [@${reply.x}](${xProfileUrl(reply.x)}): ${reply.text.replaceAll("\n", " ")} ([${reply.likes} likes](${reply.url}))`
          ),
      ]
    : [];

const profileLink = (
  people: readonly (typeof CafePersonSummary.Type)[],
  item: CafeNewsItemValue
) =>
  Option.match(profileForNewsRow(people, item), {
    onNone: () => "",
    onSome: (person) => ` · [${allStarsCopy.profileLabel}](${person.route})`,
  });

const newsItemMarkdown =
  (people: readonly (typeof CafePersonSummary.Type)[]) =>
  (item: CafeNewsItemValue, index: number) =>
    [
      `${index + 1}. [${newsKindLabels[item.kind]}] [${linkText(item.title)}](${item.url}) (${cafeDomain(item.url)})`,
      ...(item.summary === null ? [] : [`   ${item.summary}`]),
      ...(item.interest === undefined ? [] : [`   ${item.interest.why}`]),
      `   ${item.date} by ${authorMarkdown(item.author, cafeDomain(item.url))}${profileLink(people, item)}`,
      ...threadMarkdown(item),
    ].join("\n");

export const cafeNewsPageItems = (
  data: CafeDataValue,
  sort: keyof typeof newsOrder
) =>
  sort === "rank"
    ? rankCafeNews(data.news, data.rankedAt, data.people).map(
        (entry) => entry.item
      )
    : sortCafeNewsNewest(data.news);

const sortMarkdown = [
  `## ${newsCopy.sortHeading}`,
  "",
  sortSignalsLead,
  "",
  ...sortSignals.map((signal) => `- ${signal}`),
  "",
  sortRulesLead,
  "",
  ...sortRules.map((rule) => `- ${rule}`),
  "",
  `Prior art: ${sortSources.map((source) => `[${source.label}](${source.href})`).join(", ")}.`,
  "",
];

export const cafeNewsMarkdown = (
  data: CafeDataValue,
  people: typeof CafePeopleList.Type,
  sort: keyof typeof newsOrder
) => {
  const other = otherNewsOrder(sort);

  return [
    `# ${sort === "rank" ? newsCopy.heading : newsOrder.newest.heading}`,
    "",
    newsCopy.intro,
    "",
    `[${other.label}](${other.href}) · [${newsCopy.feedLabel}](/news.xml)`,
    "",
    cafeNewsPageItems(data, sort)
      .map(newsItemMarkdown(people.people))
      .join("\n\n"),
    "",
    ...(sort === "rank" ? sortMarkdown : []),
    submissionSource,
  ].join("\n");
};

const projectMarkdown = (project: CafeProjectValue) =>
  [
    `- [${linkText(project.title)}](${project.url}) ${verifiedLetters(project)
      .map((letter) => `\`${cafeLetterInitial[letter]}\``)
      .join(" ")}`,
    `  ${project.summary}`,
    `  by ${authorMarkdown(project.author, cafeDomain(project.url))} · updated ${project.date}${project.stars === null ? "" : ` · ${project.stars} stars`}`,
    ...verifiedLetters(project).map(
      (letter) => `  - ${letterNames[letter]}: ${project.stack[letter] ?? ""}`
    ),
  ].join("\n");

export const cafeDirectoryMarkdown = (data: CafeDataValue) =>
  [
    `# ${directoryCopy.heading}`,
    "",
    directoryCopy.intro,
    "",
    sortCafeProjects(data.projects, "updated").map(projectMarkdown).join("\n"),
    "",
    submissionSource,
  ].join("\n");

const sourced = (fact: {
  readonly source: string;
  readonly verified: string;
}) => `([source](${fact.source}), checked ${fact.verified})`;

const summaryLine = (person: typeof CafePersonSummary.Type) =>
  [
    `- [${linkText(person.name)}](${person.route}) \`profile:${person.id}\``,
    ...person.repos
      .slice(0, 1)
      .map((repo) => `[${repo.repo}](${repo.source}) (${repo.stars} stars)`),
  ].join(" · ");

const relationships = (
  graph: IndexValue,
  id: string,
  audience: "agent" | "human"
) => {
  const rows = adjacent(graph, id);

  return [
    "## Relationships",
    "",
    audience === "agent"
      ? `Explore with \`communityNeighbors({ nodeId: "${id}" })\`.`
      : `[Explore these connections](/community#${encodeURIComponent(id)})`,
    "",
    ...rows
      .slice(0, 20)
      .map(
        ({ node, edge }) =>
          `- ${edge.kind} · [${linkText(node.label)}](${node.url}) · \`${node.id}\` · ${edge.evidence.map((item) => `[${linkText(item.label)}](${item.url}) (${item.basis}${item.checked === undefined ? "" : `, checked ${item.checked}`})`).join(" · ")}`
      ),
    ...(audience === "agent" && rows.length > 20
      ? ["", "Continue with `offset: 20`."]
      : []),
    "",
  ];
};

export const allStarsIndexMarkdown = (list: typeof CafePeopleList.Type) => {
  const section = (heading: string, kind: "person" | "channel") => {
    const entries = list.people.filter((person) => person.kind === kind);

    return entries.length === 0
      ? []
      : [
          `## ${heading}`,
          "",
          ...entries.slice(0, 100).map(summaryLine),
          "",
          ...(entries.length > 100
            ? [
                `Showing 100 of ${entries.length}. [All profiles in the feed](/community.xml).`,
                "",
              ]
            : []),
        ];
  };

  return [
    `# ${allStarsCopy.heading}`,
    "",
    allStarsCopy.intro,
    "",
    `${allStarsTools} Follow a profile ID with \`communityNeighbors\` for cited connections. [${allStarsCopy.feedLabel}](/community.xml).`,
    "",
    ...section(allStarsCopy.peopleHeading, "person"),
    ...section(allStarsCopy.channelsHeading, "channel"),
    removalLine(null),
  ].join("\n");
};

const newsRowMarkdown = (item: CafeNewsRowValue) =>
  `- ${item.date} [${newsKindLabels[item.kind]}] [${linkText(item.title)}](${item.url}) (${cafeDomain(item.url)})`;

const entryBasisMarkdown = (entry: CafeProfileValue["entry"]) => {
  switch (entry.kind) {
    case "news": {
      return `Featured in these news items: ${entry.rows.map((url, index) => `[${index + 1}](${url})`).join(", ")}`;
    }

    case "stack": {
      return `Contributes to the pinned stack package [\`${entry.package}\`](${entry.source})`;
    }

    case "vendored": {
      return `Their [code is vendored or credited](${entry.source}) in rat-stack`;
    }

    case "work": {
      return `Public [work on the stack](${entry.project}), with [stack evidence](${entry.source}) (checked ${entry.verified})`;
    }

    default: {
      return absurd<string>(entry);
    }
  }
};

export const allStarsProfileMarkdown = (
  profile: CafeProfileValue,
  audience: "agent" | "human" = "human",
  graph?: IndexValue
) =>
  [
    `# ${profile.name}`,
    "",
    `![${linkText(profile.name)}](${profile.avatar.path})`,
    "",
    audience === "agent"
      ? `Updated ${profile.updated} · [community](/community)`
      : `Updated ${profile.updated}.`,
    "",
    ...profile.handles.map(
      (handle) =>
        `- ${handleLabels[handle.kind]}: [${handle.kind === "x" ? "@" : ""}${linkText(handle.handle)}](${handle.url})`
    ),
    "",
    "## Bio",
    "",
    ...profile.bio.map((fact) => `- ${fact.text} ${sourced(fact)}`),
    "",
    ...(profile.repos.length === 0
      ? []
      : [
          "## Repos",
          "",
          ...profile.repos.map((repo) =>
            [
              `- [${repo.repo}](${repo.source}): ${repo.stars} stars${repo.description === null ? "" : `. ${repo.description}`} (checked ${repo.verified})`,
              ...(repo.packages.length === 0
                ? []
                : [
                    `  Packages: ${repo.packages.map((entry) => `[\`${entry.name}\`](${entry.source})`).join(", ")}`,
                  ]),
            ].join("\n")
          ),
          "",
        ]),
    ...(profile.topics.length === 0
      ? []
      : [
          "## Topics",
          "",
          ...profile.topics.map(
            (entry) => `- \`${entry.topic}\` ${sourced(entry)}`
          ),
          "",
        ]),
    ...(profile.videos.length === 0
      ? []
      : [
          "## Videos",
          "",
          ...profile.videos.map(
            (video) =>
              `- ${video.date} [${linkText(video.title)}](${video.url})`
          ),
          "",
        ]),
    `## ${allStarsCopy.newsHeading}`,
    "",
    ...(profile.newsRows.length === 0
      ? [allStarsCopy.noNews]
      : profile.newsRows.map(newsRowMarkdown)),
    "",
    `Why they're here: ${entryBasisMarkdown(profile.entry)}.`,
    "",
    ...(graph === undefined
      ? []
      : relationships(graph, `profile:${profile.id}`, audience)),
    removalLine(profile.id),
  ].join("\n");
