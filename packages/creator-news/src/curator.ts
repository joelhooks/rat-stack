import { Effect, Option, Schema, Struct } from "effect";

import { entryFields, InvalidEdition, readEdition } from "./edition.js";
import type { EditionEntry } from "./edition.js";
import { inputProblem, rules, strictInput } from "./input.js";
import { NewsItemSchema, readStories } from "./snapshot.js";
import type { Publication, Story } from "./snapshot.js";

export const ReadingList = Schema.Array(
  Schema.Struct({
    ...NewsItemSchema.fields,
    notes: Schema.String.check(Schema.isMaxLength(300_000)),
  })
).check(Schema.isMaxLength(15, { message: rules.shortlist }));

export const Proposal = Schema.Array(
  Schema.Struct({
    ...entryFields,
    passage: Schema.NonEmptyString.check(
      Schema.isTrimmed(),
      Schema.isMaxLength(1200)
    ),
  })
).check(Schema.isMaxLength(15, { message: rules.shortlist }));

const decodeReading = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReadingList),
  strictInput
);

const decodeProposal = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Proposal),
  strictInput
);

type Reading = (typeof ReadingList.Type)[number];

type Draft = (typeof Proposal.Type)[number];

const sourceFields = Struct.keys(NewsItemSchema.fields);

const copyFields = ["headline", "take"] as const;

const reviewTerms =
  /\b(?:localhost|internal|confidential|private|intranet|customers?|passwords?|credentials?)\b/iu;

const reviewCopy = (entry: EditionEntry, index: number) =>
  copyFields.flatMap((field) =>
    reviewTerms.test(entry[field])
      ? [
          {
            row: index + 1,
            field,
            rule: "Confirm this technical term refers only to public information.",
          },
        ]
      : []
  );

const quotesMatch = (copy: string, passage: string) => {
  const quoted = /“(?<curly>[^“”"]+)”|"(?<straight>[^“”"]+)"/gu;

  if (/[“”"]/u.test(copy.replaceAll(quoted, ""))) {
    return false;
  }

  for (const match of copy.matchAll(quoted)) {
    const phrase = match.groups?.curly ?? match.groups?.straight;

    if (
      phrase === undefined ||
      phrase.length > 80 ||
      !passage.includes(phrase)
    ) {
      return false;
    }
  }

  return true;
};

const sentences = (text: string) =>
  text
    .replaceAll("`", "")
    .toLowerCase()
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);

const evidenceProblem = (
  draft: Draft,
  source: Reading | undefined
): Option.Option<Pick<InvalidEdition, "field" | "rule">> => {
  if (!source) {
    return Option.some({
      field: "url",
      rule: "Include this link in the reading list.",
    });
  }

  const notes = source.notes.trim();
  const material = notes || source.title;

  if (
    !material.includes(draft.passage) ||
    draft.passage.length < Math.min(12, material.length) ||
    (!notes && draft.passage !== source.title)
  ) {
    return Option.some({
      field: "passage",
      rule: "Use at least 12 exact characters from the source notes or the whole source if shorter. Without notes use the full title.",
    });
  }

  if (!notes && draft.section === "shipping") {
    return Option.some({
      field: "passage",
      rule: "Supply public release notes for a shipping claim.",
    });
  }

  const originals = new Set(sentences(notes));

  for (const field of copyFields) {
    if (!quotesMatch(draft[field], draft.passage)) {
      return Option.some({
        field,
        rule: "Match each quote to the passage and keep it within 80 characters.",
      });
    }

    if (sentences(draft[field]).some((line) => originals.has(line))) {
      return Option.some({
        field,
        rule: "Rewrite complete source sentences in your own words.",
      });
    }
  }

  return Option.none();
};

interface Cut {
  readonly url: string;
  readonly reason: "coalesced" | "older-release" | "not-selected";
}

const cutsFor = (
  stories: readonly Story[],
  entries: readonly EditionEntry[]
) => {
  const chosen = new Set(entries.map((entry) => entry.url));
  const projects = new Set<string>();
  const cuts: Cut[] = [];

  for (const { item, links, source, kind } of stories) {
    const chosenLink = links.find((link) => chosen.has(link.url));
    const primary = chosenLink ?? item;

    const older =
      kind === "Releases" &&
      source.project !== undefined &&
      projects.has(source.project);

    if (source.project !== undefined && kind === "Releases") {
      projects.add(source.project);
    }

    if (!chosenLink) {
      cuts.push({
        url: primary.url,
        reason: older ? "older-release" : "not-selected",
      });
    }

    for (const link of links) {
      if (link.url !== primary.url) {
        cuts.push({ url: link.url, reason: "coalesced" });
      }
    }
  }

  return cuts;
};

export const curateNews = Effect.fn("CreatorNews.curate")(function* curateNews(
  input: string,
  publication: Publication,
  readingText: string,
  proposalText: string
) {
  const stories = yield* readStories(input, publication);

  const readings = yield* decodeReading(readingText).pipe(
    Effect.mapError(
      (error) =>
        new InvalidEdition({
          reason: "format",
          document: "Reading list",
          ...inputProblem(error),
        })
    )
  );

  const proposal = yield* decodeProposal(proposalText).pipe(
    Effect.mapError(
      (error) =>
        new InvalidEdition({
          reason: "format",
          document: "Proposal",
          ...inputProblem(error),
        })
    )
  );

  const original = new Map(
    stories.flatMap((story) =>
      story.links.map((link) => [link.url, link] as const)
    )
  );

  const sources = new Map<string, Reading>();

  for (const [index, reading] of readings.entries()) {
    const item = original.get(reading.url);

    const field = item
      ? sourceFields.find((name) => item[name] !== reading[name])
      : "url";

    if (field !== undefined || sources.has(reading.url)) {
      return yield* new InvalidEdition({
        reason: "evidence",
        document: "Reading list",
        row: index + 1,
        field: field ?? "url",
        rule: field
          ? "Use the exact value from the approved snapshot."
          : "Include each source URL only once.",
      });
    }

    sources.set(reading.url, reading);
  }

  const entries: EditionEntry[] = [];
  const citations = [];

  for (const [index, item] of proposal.entries()) {
    const problem = evidenceProblem(item, sources.get(item.url));

    if (Option.isSome(problem)) {
      return yield* new InvalidEdition({
        reason: "evidence",
        document: "Proposal",
        row: index + 1,
        ...problem.value,
      });
    }

    const { url, section, headline, take, passage } = item;
    entries.push({ url, section, headline, take });
    citations.push({ url, take, passage });
  }

  const edition = JSON.stringify(entries, null, 2);
  yield* readEdition(edition, stories, "Proposal");

  return {
    edition,
    citations,
    cut_log: cutsFor(stories, entries),
    warnings: entries.flatMap(reviewCopy),
  };
});
