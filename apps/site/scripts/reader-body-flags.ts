import { Effect, Schema } from "effect";

import { ReaderNode } from "../../web/src/client/reader-node.js";
import type { ReaderNodeValue } from "../../web/src/client/reader-node.js";
import { ReaderFlags } from "../../web/src/client/reader/model.js";
import {
  isReaderBodyRoutePath,
  readerBodyRoutePaths,
} from "../../web/src/reader-routes.js";
import { copyPrompts } from "./component-data.ts";
import { compileReaderBody, readerNewsTitle } from "./reader-body-document.ts";
import { ReaderInputError } from "./reader-input-error.ts";
import { prepareReaderSiteInputs } from "./reader-site-inputs.ts";
import type { ReaderSiteInputs } from "./reader-site-inputs.ts";

export const readerCopyPrompts = (origin: string) =>
  Object.entries(copyPrompts).map(([id, prompt]) => ({
    id,
    label: prompt.label,
    showText: prompt.showText,
    text: prompt.text.replaceAll("__RATSTACK_ORIGIN__", origin),
  }));

const copyPromptIds = (nodes: readonly ReaderNodeValue[]): readonly string[] =>
  nodes.flatMap((node) =>
    ReaderNode.$match(node, {
      CopyPrompt: ({ id }) => [id],
      Element: ({ children }) => copyPromptIds(children),
      Text: () => [],
    })
  );

export const readerBodyFlags = Effect.fn("readerBodyFlags")(
  function* readerBodyFlags(
    origin: string,
    preloadedInputs?: ReaderSiteInputs
  ) {
    const inputs = preloadedInputs ?? (yield* prepareReaderSiteInputs);

    const pages = inputs.pages.filter((page) =>
      isReaderBodyRoutePath(page.path)
    );

    const missing = readerBodyRoutePaths.filter(
      (path) => !pages.some((page) => page.path === path)
    );

    if (missing.length > 0) {
      return yield* new ReaderInputError({
        message: `Reader routes are missing from the content manifest: ${missing.join(", ")}; regenerate content or remove them from readerBodyRoutePaths`,
        sourcePath: "apps/web/src/reader-routes.ts",
      });
    }

    const prompts = readerCopyPrompts(origin);

    return yield* Effect.validate(pages, (page) =>
      Effect.gen(function* bodyPage() {
        const body = yield* compileReaderBody(
          page.html.replaceAll("__RATSTACK_ORIGIN__", origin),
          page.sourcePath,
          prompts
        );

        const used = new Set(copyPromptIds(body.nodes));

        return yield* Schema.decodeUnknownEffect(ReaderFlags)({
          bibliography: [],
          blocks: [],
          bodyNodes: body.nodes,
          breadcrumb: body.breadcrumb,
          codeFences: [],
          copyPrompts: prompts.filter((prompt) => used.has(prompt.id)),
          heading: body.heading,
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
        });
      })
    );
  }
);
