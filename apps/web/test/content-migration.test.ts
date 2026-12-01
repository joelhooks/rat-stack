import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { htmlPlainText, htmlTokens } from "../../site/scripts/svx-ast.ts";
import { migrationHandPage } from "../scripts/migration-hand-page.ts";

const HAND_PAGE_PIPELINE = 60_000;

it.effect(
  "the migrated hand page keeps its Markdown response and ships its snippets and bibliography in prerendered HTML",
  () =>
    Effect.gen(function* handPageProof() {
      const page = yield* migrationHandPage;
      expect(page.metadata.bibliography).toHaveLength(6);
      expect(page.metadata.terms).toEqual([
        "Service construction",
        "Dependency capture",
      ]);
      expect(page.markdown).toBe(page.baseline);

      const fs = yield* FileSystem.FileSystem;

      const html = yield* fs.readFileString(
        new URL(
          "../dist/client/lore/services-capture-dependencies/index.html",
          import.meta.url
        ).pathname
      );

      const text = htmlPlainText(html);

      const figures = htmlTokens(html).filter(
        (token) => token.kind === "open" && token.name === "figure"
      );

      expect(figures).toHaveLength(2);
      expect(text).toContain("export class FileInspector");
      expect(text).toContain("FileInspector.inspect");
      expect(html).toContain('href="/lore/error-model"');
      expect(text).toContain("Sources");
      expect(text).toContain("Kit Langton");
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layerDigest])),
  HAND_PAGE_PIPELINE
);
