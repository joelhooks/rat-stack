import { LoreGroupSchema } from "@rat-stack/lore";
import {
  compileWiki,
  ContentBuildError,
  frontmatterData,
  wikiCompilerLimits,
} from "@rat-stack/lore/wiki-compiler";
import type {
  WikiDiagnostic,
  WikiSourcePage,
} from "@rat-stack/lore/wiki-compiler";
import { Effect, Result, Schema } from "effect";

import type { WikiSitePolicy } from "./Operator.context.ts";
import { publicBoundary } from "./PublicBoundary.ts";
import { WikiValidationRejected } from "./Rejections.rejection.ts";
import type { WikiHead, WikiSource } from "./WikiValues.ts";

const Field = Schema.NonEmptyString.check(Schema.isPattern(/^[^\r\n]+$/u));

const Fields = Schema.Array(Field).check(Schema.isMaxLength(32));

const Source = Schema.Union([
  Field,
  Schema.Struct({
    kind: Schema.optionalKey(Schema.Literal("linked")),
    url: Field,
    title: Field,
    publisher: Field,
    note: Field,
    accessed: Field.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  }),
  Schema.Struct({
    kind: Schema.Literal("recording"),
    title: Field,
    note: Field,
    recordedAt: Field.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  }),
]);

const Frontmatter = Schema.Struct({
  title: Field,
  research: Schema.optionalKey(Schema.Boolean),
  found: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^[A-Z][a-z]{2} [1-9][0-9]?, [0-9]{4}$/u)
    )
  ),
  preview: Schema.optionalKey(Schema.Struct({ kind: Field, detail: Field })),
  description: Schema.optionalKey(Field),
  group: Schema.optionalKey(LoreGroupSchema),
  terms: Schema.optionalKey(Fields),
  prerequisites: Schema.optionalKey(Fields),
  sources: Schema.optionalKey(
    Schema.Array(Source).check(Schema.isMaxLength(32))
  ),
});

const diagnoseFrontmatter = (
  file: string,
  line: number,
  advice: string
): WikiDiagnostic => ({
  file,
  line,
  severity: "error",
  what: "Invalid wiki frontmatter.",
  why: "Published source needs a title and only the supported metadata fields.",
  fix: advice,
});

const readPage = (
  route: string,
  source: typeof WikiSource.Type,
  origin: string
) => {
  const data = Effect.try({
    try: () => frontmatterData(source.text, source.sourcePath),
    catch: (failure) => {
      const issue = diagnoseFrontmatter(
        source.sourcePath,
        1,
        `Repair the YAML frontmatter fence in \`${source.sourcePath}\`.`
      );

      const diagnostic = Schema.is(ContentBuildError)(failure)
        ? { ...issue, cause: failure }
        : issue;

      return new WikiValidationRejected({ diagnostics: [diagnostic] });
    },
  });

  return data.pipe(
    Effect.flatMap((raw) => {
      const decoded = Schema.decodeUnknownResult(Frontmatter, {
        onExcessProperty: "error",
      })(raw);

      if (Result.isFailure(decoded)) {
        return Effect.fail(
          new WikiValidationRejected({
            diagnostics: [
              diagnoseFrontmatter(
                source.sourcePath,
                1,
                "Check `title`, `research`, `found`, `preview`, `description`, `group`, `terms`, `prerequisites`, and `sources`; remove unknown fields."
              ),
            ],
          })
        );
      }

      const metadata = decoded.success;

      const base: WikiSourcePage = {
        ...source,
        title: metadata.title,
        group: metadata.group ?? "wiki",
        routePath: route,
        id: route,
        url: `${origin}${route}`,
      };

      const page =
        metadata.group === undefined
          ? base
          : {
              ...base,
              lore: {
                description: metadata.description ?? metadata.title,
                group: metadata.group,
                slug: route.slice(1),
                terms: metadata.terms ?? [],
                sources: (metadata.sources ?? []).flatMap((entry) => {
                  if (Schema.is(Field)(entry)) {
                    return [entry];
                  }

                  return "url" in entry ? [entry.url] : [];
                }),
              },
            };

      return Effect.succeed({ page, metadata });
    })
  );
};

export const checkCandidate = Effect.fn("checkWikiCandidate")(
  function* checkCandidate(
    head: typeof WikiHead.Type,
    policy: typeof WikiSitePolicy.Type
  ) {
    const entries = Object.entries(head.pages);
    const redirects = new Map(Object.entries(head.redirects));

    const oversized = entries.find(
      ([, source]) => source.text.length > wikiCompilerLimits.pageUnits
    );

    let units = 0;

    for (const [, source] of entries) {
      units += source.text.length;
    }

    if (
      oversized !== undefined ||
      entries.length + redirects.size > wikiCompilerLimits.pages ||
      units > wikiCompilerLimits.sourceUnits
    ) {
      return yield* new WikiValidationRejected({
        diagnostics: [
          {
            file: oversized?.[1].sourcePath ?? "wiki candidate",
            line: 1,
            severity: "error",
            what: "The candidate exceeds the wiki source budget.",
            why: "The compiler must check the whole candidate without exhausting memory.",
            fix: "Split oversized pages or remove unnecessary candidate content before retrying.",
          },
        ],
      });
    }

    const boundary = publicBoundary(head, policy);

    if (boundary.length > 0) {
      return yield* new WikiValidationRejected({
        diagnostics: boundary.slice(0, wikiCompilerLimits.diagnostics),
      });
    }

    const readers = yield* Effect.forEach(
      ([route, source]: (typeof entries)[number]) =>
        readPage(route, source, policy.origin)
    )(entries);

    const compilerInput = {
      origin: policy.origin,
      pages: readers.map(({ page }) => page),
      redirects,
      knownRoutes: new Set(policy.knownRoutes),
    };

    const compiled = yield* compileWiki(
      policy.glossaryPath === undefined
        ? compilerInput
        : { ...compilerInput, glossaryPath: policy.glossaryPath }
    );

    if (!compiled.ok) {
      return yield* new WikiValidationRejected({
        diagnostics: compiled.diagnostics,
      });
    }

    return { ...compiled, readers };
  }
);
