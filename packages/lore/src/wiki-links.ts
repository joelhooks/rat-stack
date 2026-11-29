import { Schema } from "effect";

import { ContentBuildError } from "./content-error.ts";

export interface WikiLocation {
  readonly file: string;
  readonly line: number;
}

export const WikiDiagnosticSchema = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  severity: Schema.Literals(["error", "warning"]),
  file: Schema.String,
  line: Schema.Int,
  what: Schema.String,
  why: Schema.String,
  fix: Schema.String,
  cause: Schema.optionalKey(ContentBuildError),
});

export type WikiDiagnostic = typeof WikiDiagnosticSchema.Type;

export interface WikiTarget {
  readonly fragment: string;
  readonly route: string;
}

export const resolveWikiLink = (
  href: string,
  pageRoute: string,
  origin: string
): WikiTarget | undefined => {
  try {
    const base = new URL(pageRoute, origin);
    const target = new URL(href, base);

    if (target.origin !== base.origin) {
      return undefined;
    }

    return {
      fragment: target.hash.slice(1),
      route:
        target.pathname.length > 1
          ? target.pathname.replace(/\/$/u, "")
          : target.pathname,
    };
  } catch {
    return undefined;
  }
};

export const checkWikiLink = (
  href: string,
  target: WikiTarget,
  location: WikiLocation,
  hasRoute: boolean,
  anchors?: ReadonlySet<string>
): WikiDiagnostic | undefined => {
  if (!hasRoute) {
    return {
      ...location,
      severity: "error",
      what: `resolves to unserved route ${target.route}.`,
      why: "Readers would follow the link to a 404.",
      fix: `change the link to a published route, or publish a page at \`${target.route}\`.`,
    };
  }

  if (
    target.fragment !== "" &&
    anchors !== undefined &&
    !anchors.has(target.fragment)
  ) {
    return {
      ...location,
      severity: "error",
      what: `Internal link ${href} names a missing anchor on ${target.route}.`,
      why: "The page exists, but readers would not reach the intended section.",
      fix: `restore \`{#${target.fragment}}\` on the target page or update \`${href}\` in ${location.file}.`,
    };
  }

  return undefined;
};
