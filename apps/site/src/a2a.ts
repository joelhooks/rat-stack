import { Effect } from "effect";

import { read, search } from "./capabilities/index.js";

export const answerQuestion = Effect.fn("A2A.answerQuestion")(
  function* answerQuestion(question: string) {
    const searched = yield* search.handler({ limit: 3, query: question });

    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- Effect.forEach is the Effect combinator, not Array#forEach with a thisArg.
    const sources = yield* Effect.forEach(searched.matches, (match) =>
      read.handler({ id: match.id }).pipe(
        Effect.map((resource) => ({ match, resource })),
        Effect.orDie
      )
    );

    if (sources.length === 0) {
      return `No public rat-stack document matched: ${question}`;
    }

    return [
      `Source-grounded rat-stack matches for: ${question}`,
      ...sources.map(
        ({ match, resource }) =>
          `## ${resource.title}\nResource: ${resource.id}\nSource: ${resource.sourcePath}\n${match.excerpt}`
      ),
    ].join("\n\n");
  }
);
