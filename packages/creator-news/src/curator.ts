import { Effect, Option, Schema } from "effect";

import { entryFields, InvalidEdition, readEdition } from "./edition.js";
import type { EditionEntry } from "./edition.js";
import { NewsItemSchema, readStories } from "./snapshot.js";
import type { Publication, Story } from "./snapshot.js";

export const ReadingList = Schema.Array(
  Schema.Struct({
    ...NewsItemSchema.fields,
    notes: Schema.String.check(Schema.isMaxLength(300_000)),
  })
).check(Schema.isMaxLength(15));

export const Proposal = Schema.Array(
  Schema.Struct({
    ...entryFields,
    passage: Schema.NonEmptyString.check(
      Schema.isTrimmed(),
      Schema.isMaxLength(1200)
    ),
  })
).check(Schema.isMaxLength(15));

const decodeReading = Schema.decodeUnknownOption(
  Schema.fromJsonString(ReadingList),
  { onExcessProperty: "error" }
);

const decodeProposal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Proposal),
  { onExcessProperty: "error" }
);

type Reading = (typeof ReadingList.Type)[number];

type Draft = (typeof Proposal.Type)[number];

const matches = (reading: Reading, stories: readonly Story[]) =>
  stories.some((story) =>
    story.links.some(
      (link) =>
        link.url === reading.url &&
        link.source === reading.source &&
        link.title === reading.title &&
        link.creator_slug === reading.creator_slug &&
        link.published_at === reading.published_at
    )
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

const supported = (draft: Draft, source: Reading) => {
  const notes = source.notes.trim();
  const material = notes || source.title;

  if (
    !material.includes(draft.passage) ||
    draft.passage.length < Math.min(12, material.length) ||
    (!notes &&
      (draft.section === "shipping" || draft.passage !== source.title)) ||
    !quotesMatch(draft.headline, draft.passage) ||
    !quotesMatch(draft.take, draft.passage)
  ) {
    return false;
  }

  const originals = new Set(sentences(notes));
  const copy = [...sentences(draft.headline), ...sentences(draft.take)];

  return copy.every((line) => !originals.has(line));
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
  const readings = decodeReading(readingText);
  const proposal = decodeProposal(proposalText);

  if (Option.isNone(readings) || Option.isNone(proposal)) {
    return yield* new InvalidEdition({ reason: "format" });
  }

  const sources = new Map<string, Reading>();

  for (const reading of readings.value) {
    if (sources.has(reading.url) || !matches(reading, stories)) {
      return yield* new InvalidEdition({ reason: "evidence" });
    }

    sources.set(reading.url, reading);
  }

  const entries: EditionEntry[] = [];
  const citations = [];

  for (const item of proposal.value) {
    const source = sources.get(item.url);

    if (!source || !supported(item, source)) {
      return yield* new InvalidEdition({ reason: "evidence" });
    }

    const { url, section, headline, take, passage } = item;
    entries.push({ url, section, headline, take });
    citations.push({ url, take, passage });
  }

  const edition = JSON.stringify(entries, null, 2);
  yield* readEdition(edition, stories);

  return { edition, citations, cut_log: cutsFor(stories, entries) };
});
