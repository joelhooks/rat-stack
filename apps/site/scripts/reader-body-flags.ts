import { Effect } from "effect";

import {
  isReaderBodyRoutePath,
  readerBodyRoutePaths,
} from "../../web/src/reader-routes.js";
import { copyPrompts, publishCopyPrompt } from "./component-data.ts";
import { compileReaderBody } from "./reader-body-document.ts";
import { ReaderInputError } from "./reader-input-error.ts";
import type { ReaderSiteInputs } from "./reader-site-inputs.ts";
import { isSystemsSkillsRoute } from "./reader-systems-skills-routes.ts";

export const readerCopyPrompts = (origin: string) =>
  Object.entries(copyPrompts)
    .filter(([id]) => publishCopyPrompt(id))
    .map(([id, prompt]) => ({
      id,
      label: prompt.label,
      showText: prompt.showText,
      text: prompt.text.replaceAll("__RATSTACK_ORIGIN__", origin),
    }));

const projectPages = (
  pages: ReaderSiteInputs["pages"],
  generation: string,
  origin: string,
  prompts: ReturnType<typeof readerCopyPrompts>
) =>
  Effect.validate(pages, (page) =>
    Effect.gen(function* projectPage() {
      const body = yield* compileReaderBody(
        page.html.replaceAll("__RATSTACK_ORIGIN__", origin),
        page.sourcePath,
        prompts
      );

      return {
        bibliography: [],
        blocks: [],
        bodyNodes: body.nodes,
        breadcrumb: body.breadcrumb,
        codeFences: [],
        copyPrompts: prompts,
        heading: body.heading,
        newsTitle: body.newsTitle,
        origin,
        page: {
          generation,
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

export const readerLoreFlags = Effect.fn("readerLoreFlagsFrom")(
  (origin: string, inputs: ReaderSiteInputs) =>
    projectPages(
      inputs.pages.filter(
        ({ path }) => path === "/lore" || path.startsWith("/lore/")
      ),
      inputs.generation,
      origin,
      []
    )
);

export const readerSystemsSkillsFlags = Effect.fn("readerSystemsSkillsFlags")(
  (origin: string, inputs: ReaderSiteInputs) =>
    projectPages(
      inputs.pages.filter(({ path }) => isSystemsSkillsRoute(path)),
      inputs.generation,
      origin,
      readerCopyPrompts(origin)
    )
);

export const readerBodyFlags = Effect.fn("readerBodyFlags")(
  function* readerBodyFlags(origin: string, inputs: ReaderSiteInputs) {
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

    return yield* projectPages(
      pages,
      inputs.generation,
      origin,
      readerCopyPrompts(origin)
    );
  }
);
