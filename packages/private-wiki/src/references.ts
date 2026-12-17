import { Option } from "effect";

import type { CorpusSnapshot } from "./schema.js";

export const wikiLinkPath = (id: string): string =>
  `/wiki/${encodeURIComponent(id)}`;

export const blockRefPath = (lessonId: string, blockId: string): string =>
  `${wikiLinkPath(lessonId)}#${encodeURIComponent(blockId)}`;

export const citationPath = (lessonId: string, ts: string): string =>
  `${wikiLinkPath(lessonId)}#t-${String(timestampSeconds(ts))}`;

export const timestampSeconds = (ts: string): number => {
  let total = 0;

  for (const raw of ts.split(":")) {
    const part = Number(raw);

    if (Number.isFinite(part)) {
      total = total * 60 + part;
    }
  }

  return total;
};

export const formatVideoUrl = (
  videoId: string,
  seconds: number,
  videoUrlBase = "https://vimeo.com/"
): Option.Option<string> => {
  const trimmed = videoId.trim();

  if (trimmed === "") {
    return Option.none();
  }

  const base = videoUrlBase.endsWith("/") ? videoUrlBase : `${videoUrlBase}/`;

  return Option.some(
    `${base}${encodeURIComponent(trimmed)}#t=${String(Math.max(0, Math.floor(seconds)))}s`
  );
};

const WIKI_LINK_SYNTAX = /\[\[(?<id>[^\]|]+?)(?:\|(?<label>[^\]]+?))?\]\]/gu;

const BLOCK_REF_SYNTAX = /\(\((?<id>[\w-]+)\)\)/gu;

const FENCED_CODE =
  /(?:^|\n)(?<fence>```|~~~)[^\n]*\n[\s\S]*?\n\k<fence>[^\n]*(?=\n|$)/gu;

const INLINE_CODE = /(?<ticks>`+)[^`]*?\k<ticks>/gu;

export const plainClaimText = (text: string): string =>
  text.replaceAll(
    WIKI_LINK_SYNTAX,
    (_whole, id: string, label?: string) => label ?? id
  );

export interface CorpusReference {
  readonly id: string;
  readonly kind: "BlockRef" | "WikiLink";
}

export const extractReferences = (
  source: string
): readonly CorpusReference[] => {
  const prose = source.replaceAll(FENCED_CODE, "").replaceAll(INLINE_CODE, "");
  const references: CorpusReference[] = [];

  for (const match of prose.matchAll(WIKI_LINK_SYNTAX)) {
    const id = (match.groups?.id ?? "").trim();

    if (id !== "") {
      references.push({ id, kind: "WikiLink" });
    }
  }

  for (const match of prose.matchAll(BLOCK_REF_SYNTAX)) {
    const id = (match.groups?.id ?? "").trim();

    if (id !== "") {
      references.push({ id, kind: "BlockRef" });
    }
  }

  return references;
};

export interface BrokenReference {
  readonly kind: "BlockRef" | "WikiLink";
  readonly sourceId: string;
  readonly targetId: string;
}

export const checkCorpusLinks = (
  corpus: CorpusSnapshot
): readonly BrokenReference[] => {
  const knownPages = new Set<string>([
    ...corpus.pages.keys(),
    ...corpus.lessons.keys(),
    ...corpus.concepts.keys(),
    ...corpus.aliases.keys(),
  ]);

  const broken: BrokenReference[] = [];

  const scan = (sourceId: string, text: string) => {
    for (const reference of extractReferences(text)) {
      if (reference.kind === "WikiLink" && !knownPages.has(reference.id)) {
        broken.push({
          kind: "WikiLink",
          sourceId,
          targetId: reference.id,
        });
      }

      if (
        reference.kind === "BlockRef" &&
        !corpus.claims.has(reference.id) &&
        !corpus.stories.has(reference.id)
      ) {
        broken.push({
          kind: "BlockRef",
          sourceId,
          targetId: reference.id,
        });
      }
    }
  };

  for (const [id, body] of corpus.bodies) {
    scan(id, body);
  }

  for (const [id, claim] of corpus.claims) {
    scan(id, claim.text);
  }

  return broken;
};
