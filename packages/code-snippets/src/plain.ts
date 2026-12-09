import { Effect, Layer } from "effect";

import { sourceLines } from "./model.ts";
import type { Token } from "./model.ts";
import { HighlightFault, Highlighter } from "./ports.ts";

export const plainLayer = (
  languages: readonly string[] = [
    "text",
    "markdown",
    "typescript",
    "javascript",
  ]
) =>
  Layer.succeed(
    Highlighter,
    Highlighter.of({
      aliases: () => ({}),
      fingerprint: "plain@1:none",
      languages: () => languages,
      themes: () => ["none"],
      tokens: Effect.fn("Highlighter.tokens")(function* tokens(
        source: string,
        language: string
      ) {
        if (!languages.includes(language)) {
          return yield* new HighlightFault({ kind: "language" });
        }

        return sourceLines(source).map((text): Token[] => [
          { fontStyle: 0, role: "ink", text },
        ]);
      }),
    })
  );
