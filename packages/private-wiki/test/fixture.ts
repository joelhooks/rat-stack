import { Effect, FileSystem, Path } from "effect";

import type { CorpusConfig, CorpusSources } from "../src/schema.js";

export const syntheticConfig: Partial<CorpusConfig> = {
  brand: "Cedar Bench",
  chapterGroupLabel: "Bench Handbook — Chapters",
  chapterSearchPrefixes: ["Bench Handbook"],
  courseLabels: {
    "hand-tools": "Hand Tools Foundations",
  },
  pageCitationPrefix: "hb",
  subtitle: "Synthetic benchcraft corpus for cartridge tests",
  title: "Cedar Bench Field Notes",
};

const jsonl = (rows: readonly unknown[]): string =>
  rows.map((row) => JSON.stringify(row)).join("\n");

export const syntheticBodies = new Map<string, string>([
  [
    "ht-001",
    [
      "# Tuning a Smoothing Plane",
      "",
      "Start by checking the sole near [[hand-plane]] and watch for [[tearout]].",
      "",
      "## Claims",
      "",
      "((cl-ht-001))",
      "",
      "## Practice",
      "",
      "Review (ht-001 @ 02:15) and handbook note (hb-p42).",
      "",
      "```ts",
      "const ignored = '[[not-a-real-link]] ((not-a-real-claim))';",
      "```",
    ].join("\n"),
  ],
  [
    "hb-01",
    [
      "# Chapter 1: Reading Grain",
      "",
      "Always inspect [[grain-direction]] before setting the iron.",
    ].join("\n"),
  ],
  [
    "hand-plane",
    [
      "# Hand Plane",
      "",
      "A bladed tool used to flatten and smooth timber. See [[bevel-up-plane]] and ((cl-ht-001)).",
    ].join("\n"),
  ],
  [
    "bevel-up-plane",
    [
      "# Bevel-Up Plane",
      "",
      "A low-angle plane derived from [[hand-plane]] that controls [[tearout]] with a high-angle micro-bevel.",
    ].join("\n"),
  ],
  [
    "tearout",
    [
      "# Tearout",
      "",
      "Chipped grain caused by planing against [[grain-direction]].",
    ].join("\n"),
  ],
  [
    "grain-direction",
    [
      "# Grain Direction",
      "",
      "The run of wood fibers relative to the sole of a [[hand-plane]].",
    ].join("\n"),
  ],
  [
    "pb-skew",
    [
      "# Skewing the Iron",
      "",
      "Rotate the [[hand-plane]] fifteen degrees to slice tricky [[grain-direction]].",
    ].join("\n"),
  ],
]);

export const syntheticSources = (options?: {
  readonly includeMalformedRow?: boolean | undefined;
}): CorpusSources => {
  const pagesRows: unknown[] = [
    {
      altLabels: ["smoothing setup"],
      backlinks: ["hand-plane"],
      frontmatter: { order: 1 },
      id: "ht-001",
      links: ["hand-plane", "tearout"],
      path: "lessons/hand-tools/001-smoothing.md",
      summary: "How to set up a smoothing plane for wispy shavings.",
      title: "Tuning a Smoothing Plane",
      type: "lesson",
      unlinked: [],
    },
    {
      altLabels: ["chapter one"],
      backlinks: [],
      frontmatter: { order: 1, pageEnd: 55, pageStart: 30 },
      id: "hb-01",
      links: ["grain-direction"],
      path: "chapters/01-reading-grain.md",
      summary: "Reading timber fiber orientation before planing.",
      title: "Reading Grain",
      type: "chapter",
      unlinked: [],
    },
    {
      altLabels: ["bench plane", "block plane"],
      backlinks: ["ht-001", "bevel-up-plane"],
      frontmatter: {},
      id: "hand-plane",
      links: ["bevel-up-plane"],
      path: "concepts/hand-plane.md",
      summary: "Bladed hand tool for flattening and finishing timber.",
      title: "Hand Plane",
      type: "concept",
      unlinked: ["pb-skew"],
    },
    {
      altLabels: ["low-angle plane"],
      backlinks: ["hand-plane"],
      frontmatter: {},
      id: "bevel-up-plane",
      links: ["hand-plane", "tearout"],
      path: "concepts/bevel-up-plane.md",
      summary: "Plane whose blade bevel faces upward.",
      title: "Bevel-Up Plane",
      type: "concept",
      unlinked: [],
    },
    {
      altLabels: ["chip-out"],
      backlinks: ["ht-001"],
      frontmatter: {},
      id: "tearout",
      links: ["grain-direction"],
      path: "concepts/tearout.md",
      summary: "Fiber tearing caused by cutting uphill against grain.",
      title: "Tearout",
      type: "concept",
      unlinked: [],
    },
    {
      altLabels: ["fiber run"],
      backlinks: ["tearout", "hb-01"],
      frontmatter: {},
      id: "grain-direction",
      links: ["hand-plane"],
      path: "concepts/grain-direction.md",
      summary: "Orientation of wood fibers along a board.",
      title: "Grain Direction",
      type: "concept",
      unlinked: [],
    },
    {
      altLabels: ["skew cut"],
      backlinks: [],
      frontmatter: { status: "verified" },
      id: "pb-skew",
      links: ["hand-plane", "grain-direction"],
      path: "playbooks/skew-iron.md",
      summary: "Skew the plane body to lower effective cutting angle.",
      title: "Skewing the Iron",
      type: "playbook",
      unlinked: [],
    },
  ];

  const rawPages =
    options?.includeMalformedRow === true
      ? `${jsonl(pagesRows)}\n{"broken":true}\nnot-json`
      : jsonl(pagesRows);

  return {
    aliasesJson: JSON.stringify({
      "old-plane": "hand-plane",
    }),
    bodies: syntheticBodies,
    claimsJsonl: jsonl([
      {
        citedBy: ["hand-plane"],
        concepts: ["hand-plane", "tearout"],
        id: "cl-ht-001",
        kind: "rule",
        lessonId: "ht-001",
        page: 0,
        seconds: 135,
        text: "Tightening the chipbreaker reduces [[tearout]] on figured maple.",
        ts: "02:15",
      },
      {
        citedBy: ["grain-direction"],
        concepts: ["grain-direction", "tearout"],
        id: "cl-hb-042",
        kind: "principle",
        lessonId: "hb-01",
        page: 42,
        seconds: 0,
        text: "Plane downhill along [[grain-direction]] to keep fibers supported.",
        ts: "",
      },
    ]),
    conceptsJsonl: jsonl([
      {
        altLabels: ["bench plane"],
        broader: [],
        claimIds: ["cl-ht-001"],
        closeMatch: [],
        definition: "Bladed hand tool for flattening and finishing timber.",
        definitionCite: "ht-001",
        exactMatch: [],
        id: "hand-plane",
        lessons: [
          { lessonId: "ht-001", pages: [], role: "defines", ts: ["02:15"] },
        ],
        narrower: ["bevel-up-plane"],
        path: "concepts/hand-plane.md",
        prefLabel: "Hand Plane",
        related: ["tearout"],
        scopeNote: "Covers wooden and metal bench planes.",
        topConcept: true,
      },
      {
        altLabels: ["low-angle plane"],
        broader: ["hand-plane"],
        claimIds: [],
        closeMatch: [],
        definition: "Plane whose blade bevel faces upward.",
        definitionCite: "ht-001",
        exactMatch: [],
        id: "bevel-up-plane",
        lessons: [],
        narrower: [],
        path: "concepts/bevel-up-plane.md",
        prefLabel: "Bevel-Up Plane",
        related: ["tearout"],
        scopeNote: "",
        topConcept: false,
      },
      {
        altLabels: ["chip-out"],
        broader: [],
        claimIds: ["cl-ht-001", "cl-hb-042"],
        closeMatch: [],
        definition: "Fiber tearing caused by cutting uphill against grain.",
        definitionCite: "hb-01",
        exactMatch: [],
        id: "tearout",
        lessons: [{ lessonId: "hb-01", pages: [42], role: "uses", ts: [] }],
        narrower: [],
        path: "concepts/tearout.md",
        prefLabel: "Tearout",
        related: ["hand-plane", "grain-direction"],
        scopeNote: "",
        topConcept: true,
      },
      {
        altLabels: ["fiber run"],
        broader: [],
        claimIds: ["cl-hb-042"],
        closeMatch: [],
        definition: "Orientation of wood fibers along a board.",
        definitionCite: "hb-01",
        exactMatch: [],
        id: "grain-direction",
        lessons: [{ lessonId: "hb-01", pages: [42], role: "defines", ts: [] }],
        narrower: [],
        path: "concepts/grain-direction.md",
        prefLabel: "Grain Direction",
        related: ["tearout"],
        scopeNote: "",
        topConcept: true,
      },
    ]),
    edgesJsonl: jsonl([
      {
        from: "bevel-up-plane",
        to: "hand-plane",
        type: "broader",
        via: "taxonomy",
      },
      { from: "hand-plane", to: "tearout", type: "related", via: "cl-ht-001" },
    ]),
    lessonsJsonl: jsonl([
      {
        claimIds: ["cl-ht-001"],
        course: "hand-tools",
        defines: ["hand-plane"],
        duration: 485,
        id: "ht-001",
        mentions: ["tearout"],
        next: "",
        order: 1,
        path: "lessons/hand-tools/001-smoothing.md",
        prev: "",
        summary: "How to set up a smoothing plane for wispy shavings.",
        tells: [],
        title: "Tuning a Smoothing Plane",
        uses: [],
        vimeoId: "999000111",
      },
    ]),
    llmsFullTxt:
      "# Cedar Bench Field Notes (Full)\n\nSynthetic corpus full text.",
    llmsTxt:
      "# Cedar Bench Field Notes\n\nA synthetic benchcraft corpus for testing [[hand-plane]].",
    pagesJsonl: rawPages,
    quotesJsonl: jsonl([
      {
        lessonId: "ht-001",
        text: "A sharp iron whispers instead of scraping.",
        ts: "03:40",
      },
    ]),
    storiesJsonl: jsonl([
      {
        concepts: ["hand-plane", "tearout"],
        entities: [],
        id: "st-ht-001",
        lessonId: "ht-001",
        text: "Skewing the smoothing plane rescued a birdseye maple panel.",
        title: "Birdseye Maple Rescue",
        ts: ["04:10"],
      },
    ]),
    taxonomyJson: JSON.stringify({
      concepts: {
        "bevel-up-plane": {
          altLabels: ["low-angle plane"],
          broader: ["hand-plane"],
          closeMatch: [],
          definition: "Plane whose blade bevel faces upward.",
          exactMatch: [],
          narrower: [],
          prefLabel: "Bevel-Up Plane",
          related: ["tearout"],
          scopeNote: "",
        },
        "grain-direction": {
          altLabels: ["fiber run"],
          broader: [],
          closeMatch: [],
          definition: "Orientation of wood fibers along a board.",
          exactMatch: [],
          narrower: [],
          prefLabel: "Grain Direction",
          related: ["tearout"],
          scopeNote: "",
        },
        "hand-plane": {
          altLabels: ["bench plane"],
          broader: [],
          closeMatch: [],
          definition: "Bladed hand tool for flattening and finishing timber.",
          exactMatch: [],
          narrower: ["bevel-up-plane"],
          prefLabel: "Hand Plane",
          related: ["tearout"],
          scopeNote: "",
        },
        tearout: {
          altLabels: ["chip-out"],
          broader: [],
          closeMatch: [],
          definition: "Fiber tearing caused by cutting uphill against grain.",
          exactMatch: [],
          narrower: [],
          prefLabel: "Tearout",
          related: ["hand-plane", "grain-direction"],
          scopeNote: "",
        },
      },
      scheme: { title: "Cedar Bench SKOS" },
      topConcepts: ["hand-plane", "tearout", "grain-direction"],
    }),
    version: "synthetic-v1",
  };
};

export const writeSyntheticCorpusToDirectory = Effect.fn(
  "test.writeSyntheticCorpusToDirectory"
)(function* writeSyntheticCorpusToDirectory(directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sources = syntheticSources();

  const files: readonly (readonly [string, string])[] = [
    ["data/pages.jsonl", sources.pagesJsonl ?? ""],
    ["data/lessons.jsonl", sources.lessonsJsonl ?? ""],
    ["data/concepts.jsonl", sources.conceptsJsonl ?? ""],
    ["data/claims.jsonl", sources.claimsJsonl ?? ""],
    ["data/stories.jsonl", sources.storiesJsonl ?? ""],
    ["data/edges.jsonl", sources.edgesJsonl ?? ""],
    ["data/quotes.jsonl", sources.quotesJsonl ?? ""],
    ["taxonomy/concepts.json", sources.taxonomyJson ?? "{}"],
    ["scripts/aliases.json", sources.aliasesJson ?? "{}"],
    ["llms.txt", sources.llmsTxt ?? ""],
    ["llms-full.txt", sources.llmsFullTxt ?? ""],
    [
      "lessons/hand-tools/001-smoothing.md",
      syntheticBodies.get("ht-001") ?? "",
    ],
    ["chapters/01-reading-grain.md", syntheticBodies.get("hb-01") ?? ""],
    ["concepts/hand-plane.md", syntheticBodies.get("hand-plane") ?? ""],
    ["concepts/bevel-up-plane.md", syntheticBodies.get("bevel-up-plane") ?? ""],
    ["concepts/tearout.md", syntheticBodies.get("tearout") ?? ""],
    [
      "concepts/grain-direction.md",
      syntheticBodies.get("grain-direction") ?? "",
    ],
    ["playbooks/skew-iron.md", syntheticBodies.get("pb-skew") ?? ""],
  ];

  for (const [relative, content] of files) {
    const target = path.join(directory, relative);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, content);
  }
});
