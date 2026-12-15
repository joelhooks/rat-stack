// @effect-diagnostics-next-line nodeBuiltinImport:off -- Build-only synchronous SHA-256 for card bytes and approval records.
import { createHash } from "node:crypto";

import { Schema } from "effect";

const text = Schema.String.check(Schema.isPattern(/\S/u));

const hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));

export const contextualAlt = (value: string) => {
  const alt = value.trim();

  return (
    alt.length > 0 &&
    !/^(?:\/|https?:|data:|\.\.?\/)\S*$|^[^\s]+\.(?:png|jpe?g|svg|webp|gif|avif)(?:[?#].*)?$/iu.test(
      alt
    )
  );
};

export const VisualBrief = Schema.Struct({
  route: Schema.String.check(Schema.isPattern(/^\/\S*$/u)),
  kind: text,
  title: text,
  thesis: text,
  alt: Schema.String.check(Schema.makeFilter(contextualAlt)),
  caption: text,
  summary: text,
  facts: Schema.Array(Schema.Struct({ claim: text, source: text })),
  artwork: Schema.optionalKey(
    Schema.Struct({
      assetId: text,
      sha256: hash,
      briefDigest: hash,
      light: text,
      dark: text,
      svg: Schema.optionalKey(text),
    })
  ),
});

export type Brief = typeof VisualBrief.Type;

export const cardDigest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export const briefDigest = ({
  route,
  kind,
  title,
  thesis,
  alt,
  caption,
  summary,
  facts,
}: Brief) =>
  cardDigest(
    Buffer.from(
      JSON.stringify([
        route,
        kind,
        title,
        thesis,
        alt,
        caption,
        summary,
        facts.map(({ claim, source }) => [claim, source]),
      ])
    )
  );

export const artworkProblems = (brief: Brief, bytes: Uint8Array) => {
  const { artwork } = brief;

  if (artwork === undefined) {
    return ["missing artwork record"];
  }

  return [
    ...(artwork.briefDigest === briefDigest(brief)
      ? []
      : ["stale visual brief"]),
    ...(artwork.sha256 === cardDigest(bytes) ? [] : ["changed artwork bytes"]),
  ];
};

const allowedHref =
  /^#[\w.:-]+$|^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/iu;

const allowedCssUrl = /^#[\w.:-]+$/u;

const hasUnsafeReference = (source: string) => {
  for (const match of source.matchAll(
    /\b(?:[\w-]+:)?(?:href|src)\s*=\s*(?:"(?<dq>[^"]*)"|'(?<sq>[^']*)'|(?<bare>[^\s>]+))/giu
  )) {
    const value = (
      match.groups?.dq ??
      match.groups?.sq ??
      match.groups?.bare ??
      ""
    ).trim();

    if (!allowedHref.test(value)) {
      return true;
    }
  }

  for (const match of source.matchAll(/url\s*\((?<target>[^)]*)\)/giu)) {
    const raw = (match.groups?.target ?? "").trim();

    const unwrapped =
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
        ? raw.slice(1, -1).trim()
        : raw;

    if (!allowedCssUrl.test(unwrapped)) {
      return true;
    }
  }

  return false;
};

export const svgProblems = (svg: string, managed = false) => {
  const source = svg.replaceAll(/<!--[\s\S]*?-->/gu, "");

  return [
    ...(!/<svg\b/iu.test(source) ||
    /<!DOCTYPE|<!ENTITY|<\s*(?:[\w-]+:)?(?:script|foreignObject)\b|\son[\w-]+\s*=|@import/iu.test(
      source
    ) ||
    hasUnsafeReference(source)
      ? ["unsafe SVG"]
      : []),
    ...(managed && !/<title\b[^>]*>\s*[^\s<][^<]*<\/title>/iu.test(source)
      ? ["missing title"]
      : []),
    ...(managed && !/<desc\b[^>]*>\s*[^\s<][^<]*<\/desc>/iu.test(source)
      ? ["missing description"]
      : []),
  ];
};
