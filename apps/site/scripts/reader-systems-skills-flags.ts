import { Effect } from "effect";

import { compileReaderBody, readerNewsTitle } from "./reader-body-document.ts";
import { readerCopyPrompts } from "./reader-body-flags.ts";
import { prepareReaderSiteInputs } from "./reader-site-inputs.ts";
import type { ReaderSiteInputs } from "./reader-site-inputs.ts";
import { isSystemsSkillsRoute } from "./reader-systems-skills-routes.ts";

export const readerSystemsSkillsFlags = Effect.fn("readerSystemsSkillsFlags")(
  function* readerSystemsSkillsFlags(
    origin: string,
    preloadedInputs?: ReaderSiteInputs
  ) {
    const inputs = preloadedInputs ?? (yield* prepareReaderSiteInputs);

    const pages = inputs.pages.filter((page) =>
      isSystemsSkillsRoute(page.path)
    );

    const prompts = readerCopyPrompts(origin);

    return yield* Effect.validate(pages, (page) =>
      Effect.gen(function* compileSystemsSkillsPage() {
        const document = yield* compileReaderBody(
          page.html.replaceAll("__RATSTACK_ORIGIN__", origin),
          page.sourcePath,
          prompts
        );

        return {
          bibliography: [],
          blocks: [],
          bodyNodes: document.nodes,
          breadcrumb: document.breadcrumb,
          codeFences: [],
          copyPrompts: prompts,
          heading: document.heading,
          newsTitle: readerNewsTitle(page.html),
          origin,
          page: {
            generation: inputs.generation,
            metadata: page.metadata,
            path: page.path,
            sourcePath: page.sourcePath,
            status: page.status,
          },
          snippets: [],
          terms: [],
        };
      })
    );
  }
);
