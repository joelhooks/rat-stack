import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";

import { prepareReaderHome } from "../scripts/reader-build.js";
import { renderDocument } from "../src/server/reader-document.js";
import { renderEffectUiReader } from "../src/server/reader-effect-ui-page.js";

it.live(
  "the preview home build renders noindex and its preview canonical",
  () =>
    Effect.gen(function* previewHome() {
      const origin = "https://pr-17.ratstack.sh";

      const { page } = yield* prepareReaderHome.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            PREVIEW_COMMIT: "a".repeat(40),
            PREVIEW_ORIGIN: origin,
          })
        )
      );

      const assets = {
        entryScript: "/assets/reader-effect-ui.js",
        modulePreloads: [],
        stylesheets: [],
      };

      const application = yield* renderEffectUiReader(page, assets);
      const html = renderDocument(application, assets);

      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).toContain(`<link rel="canonical" href="${origin}/"`);
    }).pipe(Effect.provide(NodeServices.layer))
);
