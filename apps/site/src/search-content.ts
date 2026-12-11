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

const occurrences = (value: string, term: string, limit = Infinity) => {
  if (term === "") {
    return 0;
  }

  let count = 0;
  let offset = 0;

  while (count < limit && (offset = value.indexOf(term, offset)) !== -1) {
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

  const present = terms.filter((term) => normalized.includes(term));

  for (const term of present) {
    let at = normalized.indexOf(term);

    for (let hits = 0; at !== -1 && hits < maxHitsPerTerm; hits += 1) {
      for (const start of [
        windowStart(at, term.length),
        Math.max(0, at - leadIn),
      ]) {
        const covered = termsCovered(
          normalized.slice(start, start + excerptLength),
          present
        );

        if (covered === present.length) {
          return start;
        }

        if (covered > bestCoverage) {
          bestStart = start;
          bestCoverage = covered;
        }
      }

      at = normalized.indexOf(term, at + term.length);
    }
  }

  return bestStart;
};

const excerptAround = (
  text: string,
  normalized: string,
  queryText: string,
  terms: readonly string[]
) => {
  const start = excerptStart(normalized, queryText, terms);

  const excerpt = text
    .slice(start, start + excerptLength)
    .replaceAll(/\s+/gu, " ")
    .trim();

  return `${start > 0 ? "…" : ""}${excerpt}${start + excerptLength < text.length ? "…" : ""}`;
};

export const prepareSearch = (
  resources: readonly (typeof SearchResource.Type)[]
) => {
  const index = resources.map((resource) => ({
    resource,
    title: resource.title.toLowerCase(),
    description: resource.description.toLowerCase(),
    text: resource.text.toLowerCase(),
    loreTerms:
      resource.kind === "lore" ? resource.terms.join(" ").toLowerCase() : "",
  }));

  return (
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

    const ranked = index
      .filter(({ resource }) => kind === undefined || resource.kind === kind)
      .flatMap(({ resource, title, description, text, loreTerms }) => {
        const score =
          (queryText !== "" && title.includes(queryText) ? 40 : 0) +
          terms.reduce(
            (total, term) =>
              total +
              occurrences(title, term) * 12 +
              occurrences(loreTerms, term) * 12 +
              occurrences(description, term) * 6 +
              occurrences(text, term, 10),
            0
          );

        return queryText === "" || score > 0 ? [{ resource, score, text }] : [];
      })
      .toSorted(
        (left, right) =>
          right.score - left.score ||
          left.resource.title.localeCompare(right.resource.title)
      );

    return {
      matches: ranked.slice(0, limit).map(({ resource, score, text }) => ({
        description: resource.description,
        digest: resource.digest,
        excerpt: excerptAround(resource.text, text, queryText, terms),
        id: resource.id,
        kind: resource.kind,
        routePath: resource.routePath,
        score,
        title: resource.title,
      })),
      total: ranked.length,
    };
  };
};
