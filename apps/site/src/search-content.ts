import type { ContentKindValue } from "@rat-stack/core/contracts";

import type { SearchResource } from "./content-data.js";

type ContentKind = ContentKindValue;

export interface SearchMatch {
  readonly description: string;
  readonly digest: string;
  readonly excerpt: string;
  readonly id: string;
  readonly kind: ContentKind;
  readonly routePath: `/${string}`;
  readonly score: number;
  readonly title: string;
}

const occurrences = (value: string, term: string) => {
  if (term === "") {
    return 0;
  }

  let count = 0;
  let offset = 0;

  while ((offset = value.indexOf(term, offset)) !== -1) {
    count += 1;
    offset += term.length;
  }

  return count;
};

export interface SearchResult {
  readonly matches: readonly SearchMatch[];
  readonly total: number;
}

const excerptLength = 260;

const maxHitsPerTerm = 200;

const windowStart = (at: number, matchLength: number) =>
  Math.max(0, at - Math.floor((excerptLength - matchLength) / 2));

interface Anchor {
  readonly at: number;
  readonly length: number;
}

const anchorsOf = (normalized: string, term: string) => {
  const found: Anchor[] = [];
  let at = normalized.indexOf(term);

  while (at !== -1 && found.length < maxHitsPerTerm) {
    found.push({ at, length: term.length });
    at = normalized.indexOf(term, at + term.length);
  }

  return found;
};

const termsCovered = (excerptText: string, terms: readonly string[]) => {
  let covered = 0;

  for (const term of terms) {
    if (excerptText.includes(term)) {
      covered += 1;
    }
  }

  return covered;
};

const leadIn = 20;

const candidateStarts = (anchor: Anchor) => [
  windowStart(anchor.at, anchor.length),
  Math.max(0, anchor.at - leadIn),
];

const excerptStart = (
  normalized: string,
  queryText: string,
  terms: readonly string[]
) => {
  const phrase = queryText === "" ? -1 : normalized.indexOf(queryText);

  if (phrase !== -1) {
    return windowStart(phrase, queryText.length);
  }

  let bestStart = 0;
  let bestCoverage = 0;

  for (const anchor of terms.flatMap((term) => anchorsOf(normalized, term))) {
    for (const start of candidateStarts(anchor)) {
      const covered = termsCovered(
        normalized.slice(start, start + excerptLength),
        terms
      );

      if (covered > bestCoverage) {
        bestStart = start;
        bestCoverage = covered;
      }
    }

    if (bestCoverage === terms.length) {
      break;
    }
  }

  return bestStart;
};

const excerptAround = (
  text: string,
  queryText: string,
  terms: readonly string[]
) => {
  const start = excerptStart(text.toLowerCase(), queryText, terms);

  const excerpt = text
    .slice(start, start + excerptLength)
    .replaceAll(/\s+/gu, " ")
    .trim();

  return `${start > 0 ? "…" : ""}${excerpt}${start + excerptLength < text.length ? "…" : ""}`;
};

export const searchContent = (
  contentResources: readonly (typeof SearchResource.Type)[],
  query: string,
  requestedLimit = 5,
  kind?: ContentKind
): SearchResult => {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9@._/-]+/u)
    .filter((term) => term.length > 1);

  const limit = Math.max(1, Math.min(20, Math.trunc(requestedLimit)));
  const queryText = terms.join(" ");

  const ranked = contentResources
    .filter((resource) => kind === undefined || resource.kind === kind)
    .flatMap((resource) => {
      const title = resource.title.toLowerCase();
      const description = resource.description.toLowerCase();
      const text = resource.text.toLowerCase();

      const loreTerms =
        resource.kind === "lore" ? resource.terms.join(" ").toLowerCase() : "";

      const score =
        (queryText !== "" && title.includes(queryText) ? 40 : 0) +
        terms.reduce(
          (total, term) =>
            total +
            occurrences(title, term) * 12 +
            occurrences(loreTerms, term) * 12 +
            occurrences(description, term) * 6 +
            Math.min(10, occurrences(text, term)),
          0
        );

      return queryText === "" || score > 0 ? [{ resource, score }] : [];
    })
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        left.resource.title.localeCompare(right.resource.title)
    );

  return {
    matches: ranked.slice(0, limit).map(({ resource, score }) => ({
      description: resource.description,
      digest: resource.digest,
      excerpt: excerptAround(resource.text, queryText, terms),
      id: resource.id,
      kind: resource.kind,
      routePath: resource.routePath,
      score,
      title: resource.title,
    })),
    total: ranked.length,
  };
};
