import { describe, expect, it } from "@effect/vitest";
import { ContentKind } from "@rat-stack/core/contracts";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { contentCapabilities } from "../src/capabilities/index.js";
import { groupedCapabilityNames } from "../src/capability-groups.js";
import {
  backlinkFooterHeadings,
  indexedBodyText,
  readText,
  splitBacklinkFooters,
} from "../src/page-chrome.js";
import { searchContent } from "../src/search-content.js";
import { agentPointerMarkdown, searchIndex } from "./generated-content.js";

const chrome = [
  "For agents: start with the [agent guide]",
  "New on /news:",
  ...backlinkFooterHeadings,
];

const queryWords = [
  "effect",
  "layer",
  "cartridge",
  "foldkit",
  "pin",
  "capability",
  "alchemy",
  "hickey",
  "zzzz-no-such-word",
];

const word = Arbitrary.schema(Schema.Literals(queryWords));

const line = Arbitrary.schema(
  Schema.String.check(Schema.isPattern(/^[a-z](?:[a-z ]{0,28}[a-z])?$/u))
);

const count = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 0 }))
);

const footer = (linkedFrom: number, mentions: number) =>
  [
    ...(linkedFrom === 0
      ? []
      : [
          "## Linked from",
          "",
          ...Array.from(
            { length: linkedFrom },
            (_unused, index) =>
              `- Page ${index} → it links here → [Read page](https://ratstack.sh/lore/p${index})\n`
          ),
        ]),
    ...(mentions === 0
      ? []
      : [
          "## Unlinked mentions",
          "",
          ...Array.from(
            { length: mentions },
            (_unused, index) =>
              `- [Page ${index}](https://ratstack.sh/lore/m${index}) → mentions it\n`
          ),
        ]),
  ].join("\n");

const top = (query: string) => searchContent(searchIndex, query, 1).matches[0];

describe("the search index", () => {
  it("holds no page banner, news pointer or backlink footer", () => {
    expect(
      searchIndex.filter((entry) =>
        chrome.some((marker) => entry.text.includes(marker))
      )
    ).toEqual([]);
  });

  it("indexes every content kind the search contract names", () => {
    expect(new Set(searchIndex.map((entry) => entry.kind))).toEqual(
      new Set(ContentKind.literals)
    );
  });

  it.prop(
    "total counts every match whatever the limit, and kind filters matches",
    {
      kind: Arbitrary.schema(Schema.UndefinedOr(ContentKind)),
      limit: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 }))
      ),
      words: Arbitrary.array(word, { maxLength: 3, minLength: 1 }),
    },
    ({ kind, limit, words }) => {
      const query = words.join(" ");
      const limited = searchContent(searchIndex, query, limit, kind);
      const widest = searchContent(searchIndex, query, 20, kind);

      expect(limited.total).toBe(widest.total);
      expect(limited.matches).toHaveLength(Math.min(limit, widest.total));
      expect(limited.matches).toEqual(widest.matches.slice(0, limit));
      expect(
        limited.matches.every(
          (match) => kind === undefined || match.kind === kind
        )
      ).toBe(true);
    }
  );

  it("finds the pins page, a RatTube video and an All Stars profile first", () => {
    expect(top("effect version pin")?.routePath).toBe("/pins.md");
    expect(top("Simple Made Easy")?.kind).toBe("video");
    expect(top("Devin Jameson")).toMatchObject({
      kind: "person",
      routePath: "/all-stars/devinjameson",
    });
  });

  it("centres each excerpt on the query", () => {
    const [match] = searchContent(searchIndex, "Rich Hickey", 1).matches;

    expect(match?.excerpt.toLowerCase()).toContain("hickey");
  });

  it.prop(
    "an excerpt for scattered query words shows the words, not the page head",
    {
      gap: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 0 }))
      ),
      lead: Arbitrary.schema(
        Schema.Int.check(Schema.isBetween({ maximum: 400, minimum: 100 }))
      ),
    },
    ({ gap, lead }) => {
      const text = [
        ...Array.from({ length: lead }, () => "lorem"),
        "zebrafoo",
        ...Array.from({ length: gap }, () => "ipsum"),
        "quokkabar",
        ...Array.from({ length: 40 }, () => "dolor"),
      ].join(" ");

      const [match] = searchContent(
        [
          {
            description: "A synthetic page.",
            digest: "synthetic",
            id: "ratstack://glossary/synthetic",
            kind: "term",
            name: "synthetic",
            routePath: "/glossary",
            sourcePath: "synthetic",
            text,
            title: "Synthetic",
          },
        ],
        "quokkabar zebrafoo",
        1
      ).matches;

      expect(match?.excerpt).toContain("zebrafoo");
      expect(match?.excerpt).toContain("quokkabar");
    }
  );

  it("an excerpt for words far apart on a real page shows one of them", () => {
    const durability = searchContent(
      searchIndex,
      "backoff jitter",
      20
    ).matches.find((match) => match.routePath === "/skills/durability");

    expect(durability?.excerpt.toLowerCase()).toMatch(/backoff|jitter/u);
  });
});

describe("page chrome", () => {
  it.prop(
    "splitting a page returns its body and counts both footers",
    {
      body: Arbitrary.array(line, { maxLength: 6, minLength: 1 }),
      linkedFrom: count,
      mentions: count,
    },
    ({ body, linkedFrom, mentions }) => {
      const text = `# Title\n\n${body.join("\n")}\n`;
      const page = `${text}\n${footer(linkedFrom, mentions)}`;
      const split = splitBacklinkFooters(page);

      expect(split.body).toBe(linkedFrom + mentions === 0 ? page : text);
      expect(split.linkedFrom).toBe(linkedFrom);
      expect(split.mentions).toBe(mentions);
    }
  );

  it.prop(
    "read text drops the banner and footers and names the backlinks call",
    {
      body: Arbitrary.array(line, { maxLength: 6, minLength: 1 }),
      linkedFrom: count,
      mentions: count,
    },
    ({ body, linkedFrom, mentions }) => {
      const page = `# Title\n\n${agentPointerMarkdown}\nNew on /news: [a release](/news).\n\n${body.join("\n")}\n\n${footer(linkedFrom, mentions)}`;

      const text = readText({
        kind: "lore",
        routePath: "/lore/title",
        slug: "title",
        text: page,
      });

      expect(chrome.filter((marker) => text.includes(marker))).toEqual([]);
      expect(text).toContain(body.join("\n"));
      expect(text.includes('backlinks({ "slug": "title" })')).toBe(
        linkedFrom + mentions > 0
      );
      expect(indexedBodyText(page)).not.toContain("Backlinks:");
    }
  );
});

describe("capability groups", () => {
  it("name every hosted content capability exactly once", () => {
    expect(groupedCapabilityNames().toSorted()).toEqual(
      contentCapabilities.map(({ contract }) => contract.name).toSorted()
    );
  });
});
