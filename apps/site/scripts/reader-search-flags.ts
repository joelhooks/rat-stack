import { Effect } from "effect";

import { searchCopy } from "../../web/src/features/docs-copy.ts";
import { ReaderInputError } from "./reader-input-error.ts";
import {
  readerReferences,
  prepareReaderSiteInputs,
} from "./reader-site-inputs.ts";
import type { ReaderSiteInputs } from "./reader-site-inputs.ts";

const searchPath = "/search";

const searchSourcePath = "apps/web/src/features/app.ts";

export const readerSearchFlags = Effect.fn("readerSearchFlags")(
  function* readerSearchFlags(
    origin: string,
    preloadedInputs?: ReaderSiteInputs
  ) {
    const inputs = preloadedInputs ?? (yield* prepareReaderSiteInputs);
    const descriptor = inputs.pages.find((entry) => entry.path === searchPath);

    if (descriptor === undefined) {
      return yield* new ReaderInputError({
        message: `The content manifest has no ${searchPath} page; regenerate content before preparing the reader`,
        sourcePath: searchSourcePath,
      });
    }

    return {
      agentMarkdown: undefined,
      bibliography: [],
      blocks: [],
      references: readerReferences(descriptor),
      codeFences: [],
      copyPrompts: [],
      heading: searchCopy.heading,
      origin,
      page: {
        generation: inputs.generation,
        metadata: descriptor.metadata,
        path: searchPath,
        sourcePath: searchSourcePath,
        status: 200,
      },
      snippets: [],
      terms: [],
    };
  }
);
